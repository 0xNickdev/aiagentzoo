import { DatabaseSync, type StatementSync } from "node:sqlite";
import { checkToken } from "./check.ts";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import { capsFrom, CHAIN_OF_VENUE, type ChainFacts, type CreatorRecord, devPattern, type LaunchCode, launchCode, type PulseEvent, type PumpTape, repeatsOf, tempoOf, TIMELINE_MAX, UNIT_OF_CHAIN, type Venue } from "./pump.ts";

/** What a kept token's amounts are in, from where it launched: SOL unless the venue is on another chain. */
const unitOfVenue = (venue: string | null | undefined) => UNIT_OF_CHAIN[CHAIN_OF_VENUE[(venue ?? "") as Venue] ?? "solana"];

/**
 * The north node's long memory. The tape forgets a token after two days; this keeps what the X-Ray needs of it
 * (its facts, first-second wallets, launch bundle and dev) for at least 90 days in a SQLite file of its own,
 * and a running record per wallet: launches, dumps, snipes, crew and bundle hits.
 *
 * Wallets and tokens are stored once and referred to by integer id; the facts and wallet lists of a token sit in one
 * deflated blob. Writes are queued and land in one transaction every few seconds, so the stream never waits on disk.
 */

export type HistoryRecord = NonNullable<ReturnType<PumpTape["historyOf"]>> & { funder?: string | null; scoreFirst?: number | null };

export const HISTORY_KEEP_MS = 90 * 24 * 3_600_000;
export const TICKER_DAYS = 30;

export interface TickerRecord {
  days: number;
  launches: number;
  devs: number;
  dumped: number;
  graduated: number;
  firstAt: number | null;
  /** The highest cap any of them reached, SOL, and how many passed 85 SOL (the line the odds are read against). */
  bestCapSol: number | null;
  ran: number;
}
const DAY_MS = 24 * 3_600_000;

const ROLE = { dev: 0, early: 1, bundle: 2, crew: 3 } as const;
type Role = keyof typeof ROLE;
const ROLE_NAME: Role[] = ["dev", "early", "bundle", "crew"];
const COUNTER: Record<Role, string> = { dev: "launches", early: "snipes", bundle: "bundle_hits", crew: "crew_hits" };

/** Flags of an early wallet, packed. */
const F_BUNDLE = 1, F_CREW = 2, F_RING = 4, F_SERIAL = 8;

/** One early wallet as kept: wallet id, bought and held (in 1/10,000 of supply), seconds in, seconds to exit (-1: never), flags, snipes in 48h. */
type EarlyRow = [number, number, number, number, number, number, number];
interface Body {
  f: ChainFacts;
  e: EarlyRow[];
  /** Launch bundle: wallet id and share in 1/10,000 of supply. */
  b: Array<[number, number]>;
}

const bp = (x: number) => Math.round(x * 10_000);

/** Numbers trimmed to four decimals so the blob stays small. */
const slimFacts = (f: ChainFacts): ChainFacts => {
  const out = { ...f };
  for (const [k, v] of Object.entries(out)) {
    if (v === undefined) Reflect.deleteProperty(out, k);
    else if (typeof v === "number" && !Number.isInteger(v)) Reflect.set(out, k, Math.round(v * 10_000) / 10_000);
  }
  return out;
};

export interface HistoryEarly {
  wallet: string;
  bought: number;
  held: number;
  afterSec: number;
  exitSec: number | null;
  bundle: boolean;
  snipes48h: number;
  crew: boolean;
  ring: boolean;
  serial: boolean;
}

export interface HistoryTotals {
  wallet: string;
  launches: number;
  dumped: number;
  medianDumpMin: number | null;
  graduated: number;
  /** The creator's best launch in the store: its mint, ticker and peak cap in SOL. */
  best?: { mint: string; symbol: string; peakSol: number } | null;
  recent: CreatorRecord["recent"];
  pattern?: CreatorRecord["pattern"];
  repeats?: CreatorRecord["repeats"];
  tempo?: CreatorRecord["tempo"];
  timeline?: LaunchCode[];
}

const TOTALS_KEEP_MS = 2 * 60_000;
const TOTALS_KEEP_MAX = 20_000;

export class HistoryStore {
  readonly db: DatabaseSync;
  private pending = new Map<string, HistoryRecord>();
  /** The oldest first_seen, worked out once (it has no index) and kept up to date by writes and prunes. */
  private sinceAt: number | null | undefined;
  private readonly s: Record<string, StatementSync>;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS wallets (
        id INTEGER PRIMARY KEY,
        wallet TEXT NOT NULL UNIQUE,
        launches INTEGER NOT NULL DEFAULT 0,
        dumped INTEGER NOT NULL DEFAULT 0,
        snipes INTEGER NOT NULL DEFAULT 0,
        crew_hits INTEGER NOT NULL DEFAULT 0,
        bundle_hits INTEGER NOT NULL DEFAULT 0,
        serial INTEGER NOT NULL DEFAULT 0,
        first_seen INTEGER NOT NULL,
        last_seen INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS tokens (
        id INTEGER PRIMARY KEY,
        mint TEXT NOT NULL UNIQUE,
        symbol TEXT NOT NULL,
        name TEXT NOT NULL,
        creator_id INTEGER NOT NULL,
        venue TEXT,
        created_at INTEGER NOT NULL,
        first_seen INTEGER NOT NULL,
        graduated_at INTEGER,
        dev_sold_pct INTEGER,
        dev_dumped_at INTEGER,
        peak_curve_sol REAL,
        pool_drained_at INTEGER,
        funder TEXT,
        body BLOB NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS tokens_creator ON tokens (creator_id, created_at);
      CREATE INDEX IF NOT EXISTS tokens_created ON tokens (created_at);
      CREATE INDEX IF NOT EXISTS tokens_symbol ON tokens (symbol COLLATE NOCASE, created_at);
      CREATE INDEX IF NOT EXISTS tokens_funder ON tokens (funder, created_at) WHERE funder IS NOT NULL;
      CREATE TABLE IF NOT EXISTS wallet_tokens (
        wallet_id INTEGER NOT NULL,
        token_id INTEGER NOT NULL,
        role INTEGER NOT NULL,
        took INTEGER,
        at INTEGER NOT NULL,
        PRIMARY KEY (wallet_id, token_id, role)
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS wallet_tokens_token ON wallet_tokens (token_id);
    `);
    // Columns added after the first stores were written: what the dev took out, who was left holding, alive at last look.
    const have = new Set((this.db.prepare("PRAGMA table_info(tokens)").all() as Array<{ name: string }>).map((c) => c.name));
    for (const [name, type] of [["dev_took", "REAL"], ["left_holding", "INTEGER"], ["alive", "INTEGER"], ["cap_first", "REAL"], ["cap_peak", "REAL"], ["cap_peak_at", "INTEGER"], ["cap_dump", "REAL"], ["cap_low", "REAL"], ["cap_high", "REAL"], ["dev_first_sell_at", "INTEGER"], ["score_first", "INTEGER"]] as const) {
      if (!have.has(name)) this.db.exec(`ALTER TABLE tokens ADD COLUMN ${name} ${type}`);
    }
    const p = (sql: string) => this.db.prepare(sql);
    this.s = {
      wallet: p("INSERT INTO wallets (wallet, first_seen, last_seen) VALUES (?, ?, ?) ON CONFLICT (wallet) DO UPDATE SET last_seen = max(last_seen, excluded.last_seen) RETURNING id"),
      walletRow: p("SELECT * FROM wallets WHERE wallet = ?"),
      prev: p("SELECT id, dev_dumped_at FROM tokens WHERE mint = ?"),
      insertToken: p(`INSERT INTO tokens (mint, symbol, name, creator_id, venue, created_at, first_seen, graduated_at, dev_sold_pct, dev_dumped_at, peak_curve_sol, pool_drained_at, funder, body, updated_at, dev_took, left_holding, alive,
        cap_first, cap_peak, cap_peak_at, cap_dump, cap_low, cap_high, dev_first_sell_at, score_first)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`),
      updateToken: p(`UPDATE tokens SET symbol = ?, name = ?, graduated_at = coalesce(graduated_at, ?), dev_sold_pct = coalesce(?, dev_sold_pct),
        dev_dumped_at = coalesce(dev_dumped_at, ?), peak_curve_sol = max(coalesce(peak_curve_sol, 0), coalesce(?, 0)), pool_drained_at = coalesce(pool_drained_at, ?),
        funder = coalesce(?, funder), body = ?, updated_at = ?, dev_took = coalesce(?, dev_took), left_holding = coalesce(left_holding, ?), alive = coalesce(?, alive),
        cap_first = coalesce(cap_first, ?), cap_peak_at = CASE WHEN coalesce(?, 0) > coalesce(cap_peak, 0) THEN ? ELSE cap_peak_at END,
        cap_peak = max(coalesce(cap_peak, 0), coalesce(?, 0)), cap_dump = coalesce(cap_dump, ?), cap_low = coalesce(?, cap_low), cap_high = coalesce(?, cap_high),
        dev_first_sell_at = coalesce(dev_first_sell_at, ?), score_first = coalesce(score_first, ?) WHERE id = ?`),
      link: p("INSERT OR IGNORE INTO wallet_tokens (wallet_id, token_id, role, took, at) VALUES (?, ?, ?, ?, ?)"),
      relink: p("UPDATE wallet_tokens SET took = ? WHERE wallet_id = ? AND token_id = ? AND role = ?"),
      dumped: p("UPDATE wallets SET dumped = dumped + 1 WHERE id = ?"),
      serial: p("UPDATE wallets SET serial = 1 WHERE id = ?"),
      ...Object.fromEntries(ROLE_NAME.map((r) => [`count_${r}`, p(`UPDATE wallets SET ${COUNTER[r]} = ${COUNTER[r]} + 1 WHERE id = ?`)])),
      has: p("SELECT 1 FROM tokens WHERE mint = ?"),
      token: p("SELECT t.*, w.wallet AS creator FROM tokens t JOIN wallets w ON w.id = t.creator_id WHERE t.mint = ?"),
      recent: p(`SELECT mint, symbol, venue, created_at, dev_dumped_at, graduated_at, pool_drained_at, dev_took, left_holding, alive,
        cap_first, cap_peak, cap_peak_at, cap_dump, cap_low, cap_high, dev_first_sell_at FROM tokens WHERE creator_id = ? ORDER BY created_at DESC LIMIT 40`),
      venue: p("SELECT venue FROM tokens WHERE mint = ?"),
      walletVenue: p(`SELECT t.venue FROM wallet_tokens wt JOIN tokens t ON t.id = wt.token_id WHERE wt.wallet_id = ? ORDER BY wt.token_id DESC LIMIT 1`),
      timeline: p(`SELECT created_at, dev_dumped_at IS NOT NULL AS dumped, graduated_at IS NOT NULL AS graduated FROM tokens
        WHERE creator_id = ? AND created_at > ? AND created_at <= ? ORDER BY created_at DESC LIMIT ${TIMELINE_MAX}`),
      dumpMins: p("SELECT dev_dumped_at - created_at AS ms FROM tokens WHERE creator_id = ? AND dev_dumped_at IS NOT NULL AND created_at > ? AND created_at <= ? ORDER BY ms LIMIT 2000"),
      window: p(`SELECT count(*) AS n, sum(created_at > ?) AS n24, sum(dev_dumped_at IS NOT NULL) AS dumped, sum(graduated_at IS NOT NULL) AS graduated
        FROM tokens WHERE creator_id = ? AND created_at > ? AND created_at <= ?`),
      graduated: p("SELECT count(*) AS n FROM tokens WHERE creator_id = ? AND graduated_at IS NOT NULL"),
      best: p("SELECT mint, symbol, cap_peak FROM tokens WHERE creator_id = ? AND cap_peak IS NOT NULL ORDER BY cap_peak DESC LIMIT 1"),
      roles: p(`SELECT wt.role, wt.took, wt.at, t.mint, t.symbol, t.created_at, t.dev_dumped_at, t.graduated_at, t.pool_drained_at, c.wallet AS creator
        FROM wallet_tokens wt JOIN tokens t ON t.id = wt.token_id JOIN wallets c ON c.id = t.creator_id
        WHERE wt.wallet_id = ? ORDER BY wt.token_id DESC LIMIT ?`),
      ticker: p(`SELECT count(*) AS n, count(DISTINCT creator_id) AS devs, sum(dev_dumped_at IS NOT NULL) AS dumped, sum(graduated_at IS NOT NULL) AS graduated, min(created_at) AS first,
        max(cap_peak) AS best, sum(cap_peak >= 85) AS ran
        FROM tokens WHERE symbol = ? COLLATE NOCASE AND created_at > ? AND mint <> ?`),
      // The first row written is the earliest seen: by rowid it is one step, where min(first_seen) walked every token
      // (no index on it; 25 s on a cold disk, inside the first feed build after a restart).
      since: p("SELECT first_seen AS at FROM tokens ORDER BY id LIMIT 1"),
      counts: p("SELECT (SELECT count(*) FROM tokens) AS tokens, (SELECT count(*) FROM wallets) AS wallets"),
      oldTokens: p("SELECT id FROM tokens WHERE created_at < ? LIMIT ?"),
      walletPage: p("SELECT id, last_seen FROM wallets WHERE id > ? ORDER BY id LIMIT ?"),
    };
  }

  /** Queued for the next flush; a later record of the same token replaces an earlier one. */
  enqueue(rec: HistoryRecord): void {
    this.pending.set(rec.mint, rec);
  }

  get queued(): number {
    return this.pending.size;
  }

  /** Writes everything queued in one transaction. */
  flush(now = Date.now()): number {
    if (!this.pending.size) return 0;
    const batch = [...this.pending.values()];
    this.pending = new Map();
    this.write(batch, now);
    return batch.length;
  }

  write(records: HistoryRecord[], now = Date.now()): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const r of records) this.writeOne(r, now);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  private walletId(wallet: string, at: number): number {
    return Number((this.s.wallet!.get(wallet, at, at) as { id: number | bigint }).id);
  }

  private link(walletId: number, tokenId: number, role: Role, took: number | null, at: number): void {
    const { changes } = this.s.link!.run(walletId, tokenId, ROLE[role], took, at);
    if (Number(changes) > 0) this.s[`count_${role}`]!.run(walletId);
    else if (took !== null) this.s.relink!.run(took, walletId, tokenId, ROLE[role]);
  }

  private writeOne(r: HistoryRecord, now: number): void {
    const creatorId = this.walletId(r.creator, now);
    const early = r.early.slice(0, 30).map((e) => ({ e, id: this.walletId(e.wallet, now) }));
    const bundle = r.bundle.slice(0, 12).map((b) => ({ b, id: this.walletId(b.wallet, now) }));
    const body: Body = {
      f: slimFacts(r.facts),
      e: early.map(({ e, id }): EarlyRow => [id, bp(e.bought), bp(e.held), e.afterSec, e.exitSec ?? -1, (e.bundle ? F_BUNDLE : 0) | (e.crew ? F_CREW : 0) | (e.ring ? F_RING : 0) | (e.serial ? F_SERIAL : 0), e.snipes48h]),
      b: bundle.map(({ b, id }) => [id, bp(b.share)]),
    };
    const blob = deflateRawSync(JSON.stringify(body));
    const graduatedAt = r.graduated ? now : null;
    const drainedAt = r.drained ? now : null;
    const c = r.caps ?? { capFirst: null, capPeak: null, capPeakAt: null, capDump: null, capLow: null, capHigh: null, devFirstSellAt: null };
    const prev = this.s.prev!.get(r.mint) as { id: number | bigint; dev_dumped_at: number | null } | undefined;
    let tokenId: number;
    if (!prev) {
      if (this.sinceAt === null) this.sinceAt = now;
      tokenId = Number((this.s.insertToken!.get(r.mint, r.symbol, r.name, creatorId, r.venue, r.createdAt, now, graduatedAt, r.devSoldPct, r.dumpedAt, r.curveSol, drainedAt, r.funder ?? null, blob, now, r.devTookSol ?? null, r.leftHolding ?? null, r.alive === undefined ? null : r.alive ? 1 : 0,
        c.capFirst, c.capPeak, c.capPeakAt, c.capDump, c.capLow, c.capHigh, c.devFirstSellAt, r.scoreFirst ?? null) as { id: number | bigint }).id);
    } else {
      tokenId = Number(prev.id);
      this.s.updateToken!.run(r.symbol, r.name, graduatedAt, r.devSoldPct, r.dumpedAt, r.curveSol, drainedAt, r.funder ?? null, blob, now, r.devTookSol ?? null, r.leftHolding ?? null, r.alive === undefined ? null : r.alive ? 1 : 0,
        c.capFirst, c.capPeak, c.capPeakAt, c.capPeak, c.capDump, c.capLow, c.capHigh, c.devFirstSellAt, r.scoreFirst ?? null, tokenId);
    }
    this.link(creatorId, tokenId, "dev", null, r.createdAt);
    if (r.dumpedAt !== null && (!prev || prev.dev_dumped_at === null)) this.s.dumped!.run(creatorId);
    for (const { e, id } of early) {
      this.link(id, tokenId, "early", bp(e.bought), r.createdAt);
      if (e.crew) this.link(id, tokenId, "crew", bp(e.bought), r.createdAt);
      if (e.serial) this.s.serial!.run(id);
    }
    for (const { b, id } of bundle) this.link(id, tokenId, "bundle", bp(b.share), r.createdAt);
  }

  has(mint: string): boolean {
    return Boolean(this.s.has!.get(mint));
  }

  /** When the store first saw a token: the X-Ray says how far back it remembers. */
  /** Where a kept token launched, or null when the store never kept it: the venue names the chain for a 0x address. */
  venueOf(mint: string): string | null {
    return ((this.s.venue!.get(mint) as { venue: string | null } | undefined)?.venue) ?? null;
  }

  /** The venue of the last token a kept wallet had a part in, for the chain of a 0x wallet. */
  walletVenue(wallet: string): string | null {
    const w = this.s.walletRow!.get(wallet) as { id: number } | undefined;
    if (!w) return null;
    return ((this.s.walletVenue!.get(w.id) as { venue: string | null } | undefined)?.venue) ?? null;
  }

  since(): number | null {
    if (this.sinceAt === undefined) this.sinceAt = ((this.s.since!.get() as { at: number | null } | undefined)?.at) ?? null;
    return this.sinceAt;
  }

  counts(): { tokens: number; wallets: number } {
    const c = this.s.counts!.get() as { tokens: number; wallets: number };
    return { tokens: Number(c.tokens), wallets: Number(c.wallets) };
  }

  private walletsById(ids: number[]): Map<number, string> {
    const uniq = [...new Set(ids)];
    if (!uniq.length) return new Map();
    const rows = this.db.prepare(`SELECT id, wallet FROM wallets WHERE id IN (${uniq.map(() => "?").join(",")})`).all(...uniq) as Array<{ id: number; wallet: string }>;
    return new Map(rows.map((r) => [Number(r.id), r.wallet]));
  }

  /** A token rebuilt from history, shaped like the tape's own reading, or null when it was never kept. */
  report(mint: string, now = Date.now()) {
    const row = this.s.token!.get(mint) as
      | { creator_id: number; creator: string; symbol: string; name: string; venue: string | null; created_at: number; first_seen: number; graduated_at: number | null; dev_dumped_at: number | null; dev_sold_pct: number | null; peak_curve_sol: number | null; pool_drained_at: number | null; funder: string | null; body: Uint8Array; updated_at: number }
      | undefined;
    if (!row) return null;
    const body = JSON.parse(inflateRawSync(row.body).toString()) as Body;
    const names = this.walletsById([...body.e.map((e) => e[0]), ...body.b.map((b) => b[0])]);
    const early: HistoryEarly[] = body.e.flatMap(([id, bought, held, afterSec, exitSec, flags, snipes48h]) => {
      const wallet = names.get(id);
      if (!wallet) return [];
      return [{ wallet, bought: bought / 10_000, held: held / 10_000, afterSec, exitSec: exitSec < 0 ? null : exitSec, bundle: Boolean(flags & F_BUNDLE), snipes48h, crew: Boolean(flags & F_CREW), ring: Boolean(flags & F_RING), serial: Boolean(flags & F_SERIAL) }];
    });
    const bundle = body.b.flatMap(([id, share]) => (names.has(id) ? [{ wallet: names.get(id)!, share: share / 10_000 }] : []));
    const facts: ChainFacts = { ...body.f, ageMin: Math.max(0, Math.round((now - row.created_at) / 60_000)), graduated: body.f.graduated || row.graduated_at !== null, ...(row.pool_drained_at !== null ? { drained: true } : {}) };
    return {
      mint,
      symbol: row.symbol,
      name: row.name,
      creator: row.creator,
      createdAt: row.created_at,
      venue: row.venue,
      facts,
      early,
      bundle,
      funder: row.funder,
      graduatedAt: row.graduated_at,
      devDumpedAt: row.dev_dumped_at,
      poolDrainedAt: row.pool_drained_at,
      peakCurveSol: row.peak_curve_sol,
      recordedAt: row.updated_at,
      // What the check would have read at launch: the creator's two days up to this token.
      creatorRecord: this.creatorRecord(row.creator, row.created_at),
    };
  }

  /** The creator's record over the 48 hours up to `end`, shaped like the tape's. */
  creatorRecord(wallet: string, end = Date.now()): CreatorRecord | null {
    const w = this.s.walletRow!.get(wallet) as { id: number } | undefined;
    if (!w) return null;
    const win = this.s.window!.get(end - DAY_MS, w.id, end - 2 * DAY_MS, end) as { n: number; n24: number | null; dumped: number | null; graduated: number | null };
    if (!Number(win.n)) return null;
    return {
      wallet,
      launches24h: Number(win.n24 ?? 0),
      launches48h: Number(win.n),
      dumped: Number(win.dumped ?? 0),
      medianDumpMin: this.medianDumpMin(w.id, end - 2 * DAY_MS, end),
      graduated: Number(win.graduated ?? 0),
      ...this.habitsOf(w.id, end),
      timeline: this.timelineOf(w.id, end - 2 * DAY_MS, end),
    };
  }

  /**
   * Everything the store holds on a creator, back to its first day. Kept two minutes per wallet: the feed asks for every
   * coin on its boards each build (every three seconds), and these five queries were 1.5 s of a 2 s build on north.
   */
  creatorTotals(wallet: string, now = Date.now(), budget?: { left: number }): HistoryTotals | null | undefined {
    const had = this.totalsKept.get(wallet);
    if (had && now - had.at < TOTALS_KEEP_MS) return had.v;
    // A feed build with a reader off the thread never reads here: the wallet is asked for there, undefined until it lands.
    if (budget && this.totalsAsk) {
      this.totalsAsk(wallet);
      return had?.v;
    }
    // A caller with a budget (a feed build) reads only so many from the store; past it, undefined: not read yet.
    if (budget && budget.left-- <= 0) return undefined;
    const v = this.creatorTotalsRead(wallet);
    this.totalsKept.delete(wallet);
    this.totalsKept.set(wallet, { at: now, v });
    if (this.totalsKept.size > TOTALS_KEEP_MAX) this.totalsKept.delete(this.totalsKept.keys().next().value!);
    return v;
  }

  private readonly totalsKept = new Map<string, { at: number; v: HistoryTotals | null }>();
  /** Set when a worker reads creator totals for the feed (history-totals.ts); null reads them here. */
  totalsAsk: ((wallet: string) => void) | null = null;

  /** A creator's totals read elsewhere, kept as if read here. */
  keepTotals(wallet: string, v: HistoryTotals | null, now = Date.now()): void {
    this.totalsKept.delete(wallet);
    this.totalsKept.set(wallet, { at: now, v });
    if (this.totalsKept.size > TOTALS_KEEP_MAX) this.totalsKept.delete(this.totalsKept.keys().next().value!);
  }

  creatorTotalsRead(wallet: string): HistoryTotals | null {
    const w = this.s.walletRow!.get(wallet) as { id: number; launches: number; dumped: number } | undefined;
    if (!w || !w.launches) return null;
    return {
      wallet,
      launches: Number(w.launches),
      dumped: Number(w.dumped),
      medianDumpMin: this.medianDumpMin(w.id, 0, Number.MAX_SAFE_INTEGER),
      graduated: Number((this.s.graduated!.get(w.id) as { n: number }).n),
      best: ((b) => (b ? { mint: b.mint, symbol: b.symbol ?? "", peakSol: Math.round(Number(b.cap_peak)) } : null))(this.s.best!.get(w.id) as { mint: string; symbol: string | null; cap_peak: number } | undefined),
      ...this.habitsOf(w.id),
      timeline: this.timelineOf(w.id, 0, Number.MAX_SAFE_INTEGER),
    };
  }

  /** The creator's launches between two times as one letter each, oldest first, the newest TIMELINE_MAX of them. */
  private timelineOf(creatorId: number, from: number, to: number, now = Date.now()): LaunchCode[] {
    const rows = this.s.timeline!.all(creatorId, from, to) as Array<{ created_at: number; dumped: number; graduated: number }>;
    return rows.reverse().map((r) => launchCode({ createdAt: Number(r.created_at), dumped: Boolean(r.dumped), graduated: Boolean(r.graduated) }, now));
  }

  private medianDumpMin(creatorId: number, from: number, to: number): number | null {
    const ms = (this.s.dumpMins!.all(creatorId, from, to) as Array<{ ms: number }>).map((r) => Math.max(0, Math.round(Number(r.ms) / 60_000)));
    return ms.length ? ms[Math.floor(ms.length / 2)]! : null;
  }

  /** The last launches for the list, and the habits read from the last forty. */
  private habitsOf(creatorId: number, now = Date.now()) {
    const all = this.recentOf(creatorId);
    return { recent: all.slice(0, 12), pattern: devPattern(all), repeats: repeatsOf(all), tempo: tempoOf(all, now) };
  }

  private recentOf(creatorId: number): CreatorRecord["recent"] {
    type Row = { mint: string; symbol: string; venue: string | null; created_at: number; dev_dumped_at: number | null; graduated_at: number | null; pool_drained_at: number | null; dev_took: number | null; left_holding: number | null; alive: number | null;
      cap_first: number | null; cap_peak: number | null; cap_peak_at: number | null; cap_dump: number | null; cap_low: number | null; cap_high: number | null; dev_first_sell_at: number | null };
    return (this.s.recent!.all(creatorId) as Row[]).map((t) => ({
      mint: t.mint,
      symbol: t.symbol,
      createdAt: t.created_at,
      dumpedAfterMin: t.dev_dumped_at === null ? null : Math.max(0, Math.round((t.dev_dumped_at - t.created_at) / 60_000)),
      dumpedAfterSec: t.dev_dumped_at === null ? null : Math.max(0, Math.round((t.dev_dumped_at - t.created_at) / 1000)),
      // Rows written before 3 Dec for coins quoted in another token hold that token's units: not shown as SOL.
      devTookSol: t.dev_took != null && (t.venue == null || Math.abs(t.dev_took) <= 1000) ? t.dev_took : null,
      leftHolding: t.left_holding,
      alive: t.pool_drained_at !== null ? false : t.alive === null ? null : t.alive === 1,
      graduated: t.graduated_at !== null,
      ...capsFrom({ capFirst: t.cap_first, capPeak: t.cap_peak, capPeakAt: t.cap_peak_at, capDump: t.cap_dump, capLow: t.cap_low, capHigh: t.cap_high, devFirstSellAt: t.dev_first_sell_at, createdAt: t.created_at }, unitOfVenue(t.venue)),
    }));
  }

  /** Earlier launches under the same ticker in the last thirty days, this one left out: recycled tickers are a rug habit. */
  ticker(symbol: string, mint: string, now = Date.now()): TickerRecord | null {
    const sym = symbol.trim();
    if (!sym) return null;
    const r = this.s.ticker!.get(sym, now - TICKER_DAYS * 86_400_000, mint) as { n: number; devs: number; dumped: number | null; graduated: number | null; first: number | null; best: number | null; ran: number | null };
    return { days: TICKER_DAYS, launches: Number(r.n), devs: Number(r.devs), dumped: Number(r.dumped ?? 0), graduated: Number(r.graduated ?? 0), firstAt: r.first, bestCapSol: r.best == null ? null : Math.round(Number(r.best)), ran: Number(r.ran ?? 0) };
  }

  /** The wallet dossier: its counters and its last tokens, each with the roles it played there. */
  wallet(wallet: string, limit = 50) {
    const w = this.s.walletRow!.get(wallet) as
      | { id: number; launches: number; dumped: number; snipes: number; crew_hits: number; bundle_hits: number; serial: number; first_seen: number; last_seen: number }
      | undefined;
    if (!w) return null;
    const rows = this.s.roles!.all(w.id, limit * 4) as Array<{ role: number; took: number | null; mint: string; symbol: string; created_at: number; dev_dumped_at: number | null; graduated_at: number | null; pool_drained_at: number | null; creator: string }>;
    const tokens = new Map<string, { mint: string; symbol: string; createdAt: number; creator: string; roles: Role[]; took: number | null; devDumpedAfterMin: number | null; graduated: boolean; drained: boolean }>();
    for (const r of rows) {
      let t = tokens.get(r.mint);
      if (!t) {
        if (tokens.size >= limit) break;
        t = {
          mint: r.mint,
          symbol: r.symbol,
          createdAt: r.created_at,
          creator: r.creator,
          roles: [],
          took: null,
          devDumpedAfterMin: r.dev_dumped_at === null ? null : Math.max(0, Math.round((r.dev_dumped_at - r.created_at) / 60_000)),
          graduated: r.graduated_at !== null,
          drained: r.pool_drained_at !== null,
        };
        tokens.set(r.mint, t);
      }
      const role = ROLE_NAME[r.role];
      if (role && !t.roles.includes(role)) t.roles.push(role);
      if (r.took !== null && (role === "early" || t.took === null)) t.took = r.took / 10_000;
    }
    return {
      wallet,
      launches: Number(w.launches),
      dumped: Number(w.dumped),
      snipes: Number(w.snipes),
      crewHits: Number(w.crew_hits),
      bundleHits: Number(w.bundle_hits),
      serial: Boolean(w.serial),
      firstSeen: w.first_seen,
      lastSeen: w.last_seen,
      tokens: [...tokens.values()],
    };
  }

  /**
   * Drops tokens created before the cutoff, with their wallet links, a chunk per transaction; then wallets not seen
   * since. Yields between chunks so the stream keeps flowing.
   */
  async prune(now = Date.now(), keepMs = HISTORY_KEEP_MS, chunk = 2_000): Promise<{ tokens: number; wallets: number }> {
    const cutoff = now - keepMs;
    const pause = () => new Promise<void>((r) => setImmediate(r));
    let tokens = 0;
    let wallets = 0;
    for (;;) {
      const ids = (this.s.oldTokens!.all(cutoff, chunk) as Array<{ id: number }>).map((r) => Number(r.id));
      if (!ids.length) break;
      const list = ids.map(() => "?").join(",");
      this.db.exec("BEGIN IMMEDIATE");
      this.db.prepare(`DELETE FROM wallet_tokens WHERE token_id IN (${list})`).run(...ids);
      this.db.prepare(`DELETE FROM tokens WHERE id IN (${list})`).run(...ids);
      this.db.exec("COMMIT");
      tokens += ids.length;
      this.sinceAt = undefined;
      await pause();
    }
    let after = 0;
    for (;;) {
      const page = this.s.walletPage!.all(after, chunk * 5) as Array<{ id: number; last_seen: number }>;
      if (!page.length) break;
      after = Number(page[page.length - 1]!.id);
      // Wallets outlive their tokens four times over: a cabal's record is worth more the longer it runs.
      const old = page.filter((r) => r.last_seen < now - keepMs * 4).map((r) => Number(r.id));
      if (old.length) {
        this.db.prepare(`DELETE FROM wallets WHERE id IN (${old.map(() => "?").join(",")})`).run(...old);
        wallets += old.length;
      }
      await pause();
    }
    return { tokens, wallets };
  }

  close(): void {
    this.db.close();
  }
}

export interface HistoryOptions {
  /** The funder already traced for a creator, if any. */
  funderOf?: (creator: string) => string | null | undefined;
  log?: (m: string) => void;
  flushMs?: number;
  /** Walk the tape already in memory into the store, a slice at a time. */
  backfill?: boolean;
}

/** When a token is written after its launch: the first seconds settled, then the first quarter hour, then three hours in. */
const SETTLE_MS = [60_000, 15 * 60_000, 3 * 3_600_000];
const QUEUE_MAX = 200_000;

/**
 * Feeds the store from the tape: each launch is written as its first minute settles and twice more later, and a
 * token is written again at once when its dev dumps, it graduates or its pool is drained.
 */
export function startHistory(store: HistoryStore, tape: PumpTape, { funderOf, log = () => {}, flushMs = 5_000, backfill = true }: HistoryOptions = {}): () => void {
  const queues = SETTLE_MS.map((delay) => ({ delay, items: [] as Array<[number, string]> }));
  const soon = new Set<string>();
  const previous = tape.onMoment;
  tape.onMoment = (e: PulseEvent) => {
    previous?.(e);
    if (e.kind === "launch" || e.kind === "serial") {
      for (const q of queues) if (q.items.length < QUEUE_MAX) q.items.push([e.at + q.delay, e.mint]);
    } else if (e.kind === "dump" || e.kind === "graduated" || e.kind === "drained") soon.add(e.mint);
  };
  const take = (mint: string, now: number) => {
    const rec = tape.historyOf(mint, now);
    if (!rec) return;
    // The score as it stood when first written (a minute in): kept untouched, so the score can be checked against
    // what happened later without the dump it later saw leaking into it.
    const scoreFirst = checkToken(mint, { symbol: rec.symbol, facts: rec.facts, creatorRecord: tape.creator(rec.creator, now) }, { now }).score;
    store.enqueue({ ...rec, funder: funderOf?.(rec.creator) ?? null, scoreFirst });
  };
  // The coins due are read a few at a time with the thread handed back between them (in one go: 1.3 s, 29 Dec).
  let busy = false;
  // On the way down (sync) it never waits: the process ends right after, and an awaited step would never run.
  const tick = async (sync = false) => {
    if (busy && !sync) return;
    busy = true;
    const now = Date.now();
    try {
      const due = new Set(soon);
      soon.clear();
      for (const q of queues) {
        let n = 0;
        while (n < q.items.length && q.items[n]![0] <= now) due.add(q.items[n++]![1]);
        if (n) q.items.splice(0, n);
      }
      let since = Date.now();
      for (const mint of due) {
        take(mint, now);
        if (!sync && Date.now() - since >= 25) {
          await new Promise<void>((r) => setImmediate(r));
          since = Date.now();
        }
      }
      store.flush(now);
    } catch (error) {
      log(`history not written: ${(error as Error).message}`);
    } finally {
      busy = false;
    }
  };
  const flushTimer = setInterval(() => void tick(), flushMs);
  flushTimer.unref();

  let stopped = false;
  if (backfill) {
    void (async () => {
      const mints = tape.mints();
      let added = 0;
      for (let i = 0; i < mints.length && !stopped; i += 100) {
        const now = Date.now();
        try {
          const fresh = mints.slice(i, i + 100).filter((m) => !store.has(m));
          for (const m of fresh) take(m, now);
          added += fresh.length;
          store.flush(now);
        } catch (error) {
          log(`history backfill: ${(error as Error).message}`);
        }
        await new Promise((r) => setTimeout(r, 100));
      }
      log(`history backfilled ${added} tokens from the tape`);
    })();
  }

  const prune = async () => {
    try {
      const r = await store.prune();
      if (r.tokens || r.wallets) log(`history pruned ${r.tokens} tokens, ${r.wallets} wallets older than 90 days`);
    } catch (error) {
      log(`history not pruned: ${(error as Error).message}`);
    }
  };
  const firstPrune = setTimeout(prune, 10 * 60_000);
  firstPrune.unref();
  const pruneTimer = setInterval(prune, DAY_MS);
  pruneTimer.unref();

  return () => {
    stopped = true;
    clearInterval(flushTimer);
    clearTimeout(firstPrune);
    clearInterval(pruneTimer);
    tape.onMoment = previous;
    void tick(true);
  };
}
