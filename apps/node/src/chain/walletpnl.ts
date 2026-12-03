import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import { CROWD } from "./crowd.ts";

/**
 * Per-wallet SOL ledger and the smart wallets read from it.
 *
 * Every SOL-paired trade the tape applies (pump.fun curve and PumpSwap pools) adds its SOL to the trader's row for that
 * coin: SOL in on a buy, SOL out on a sell. The hot path only touches a Map; rows land in history.db in one
 * transaction every half minute, and pairs older than 90 days are dropped. Once a day the wallets are scored by
 * realized PnL (SOL out less SOL in, on the coins they sold), each coin weighted down by how long ago it was last
 * traded, and the top wallets with enough coins sold become the smart wallets list.
 *
 * Realized means "sold at least once": a coin still held counts its buys against what was sold so far, so a wallet
 * holding a winner is under-counted, never over-counted. Fees and SOL moved outside these pools are not seen.
 */

export const PNL = {
  /** Trades smaller than this are dust: bots' bumps and probes, left out. */
  minSol: 0.001,
  /** Pending pairs held in memory between flushes; past it new pairs wait for the next flush (counted as dropped). */
  maxPending: 100_000,
  flushMs: 30_000,
  keepMs: 90 * 24 * 3_600_000,
  /** Pairs with less than this much SOL through them are dropped after two days: they never decide a score. */
  dustSol: 0.1,
  dustAfterMs: 2 * 24 * 3_600_000,
  /** Hard cap on rows (about 250 bytes each on disk, so ~2.5 GB): past it the least recently traded pairs go first. */
  maxRows: 10_000_000,
  /** Scoring: a coin's PnL halves in weight every this long since it was last traded. */
  halfLifeMs: 14 * 24 * 3_600_000,
  /** A wallet is ranked once it sold at least this many coins. */
  minSold: 10,
  top: 200,
  /**
   * Quality over size (29 Nov): a wallet is listed only when its per-coin return (SOL out over SOL in, minus one,
   * capped at rMax) is steady: t-stat of the mean over tMin (one-sided 95%) and the spread under sdMax. One lucky 50x
   * among losses is not skill.
   */
  rMax: 10,
  tMin: 1.645,
  sdMax: 1,
  /** Wallets grouped per query while scoring, so the event loop breathes between groups. */
  chunk: 5_000,
} as const;

interface Pending {
  i: number;
  o: number;
  f: number;
  l: number;
}

export interface SmartWallet {
  wallet: string;
  /** Recency-weighted realized SOL, and the plain sum. */
  score: number;
  realizedSol: number;
  /** Coins sold at least once, and of those the ones that brought back more than they cost. */
  sold: number;
  wins: number;
  solIn: number;
  lastTs: number;
  /** Per-coin return: mean, spread and t-stat over the sold coins (added 29 Nov). */
  meanR?: number;
  sdR?: number;
  tStat?: number;
  /** Other wallets of the same cluster that also ranked, left out in favour of this one. */
  linked: number;
}

export interface SmartList {
  at: number;
  minSold: number;
  halfLifeDays: number;
  scanned: number;
  excluded: { operators: number; linked: number; noisy?: number };
  wallets: SmartWallet[];
}

export interface SmartDeps {
  /** A cluster id for a wallet: an operator group, or the funder it shares with others. Null when it stands alone. */
  clusterOf?: (wallet: string) => string | null;
  /** True for a wallet in the operator graph: launch wallets trading their own coins are not smart money. */
  isOperator?: (wallet: string) => boolean;
  /** clusterOf for many wallets at once, answered elsewhere (the worker asks the main thread). Used when given. */
  clustersOf?: (wallets: string[]) => Promise<Array<string | null>>;
}

/** Pending pairs as plain arrays for postMessage: keys "wallet:mint", and in, out, first, last per key in nums. */
export interface PnlRows {
  keys: string[];
  nums: Float64Array;
}

const DUST_WINDOW_MS = 3_600_000;
const DUST_OVERLAP_MS = 24 * 3_600_000;
const r4 = (n: number) => Math.round(n * 10_000) / 10_000;

export class WalletLedger {
  /** Null on the main thread: there it only gathers fills and hands them to the worker that writes them. */
  readonly db: DatabaseSync | null;
  private pending = new Map<string, Pending>();
  private readonly s: Record<string, StatementSync> = {};
  /** Fills seen, pairs flushed, pairs left out when the pending map was full; read for the resource numbers. */
  readonly stats = { fills: 0, flushed: 0, dropped: 0, flushMsMax: 0 };
  /** Dust is cleared up to here already (last_ts, ms); a restart walks from the oldest row again. */
  private dustDone: number | null = null;

  constructor(db: DatabaseSync | null) {
    this.db = db;
    if (!db) return;
    db.exec(`
      CREATE TABLE IF NOT EXISTS wallet_pnl (
        wallet TEXT NOT NULL,
        mint TEXT NOT NULL,
        sol_in REAL NOT NULL DEFAULT 0,
        sol_out REAL NOT NULL DEFAULT 0,
        first_ts INTEGER NOT NULL,
        last_ts INTEGER NOT NULL,
        PRIMARY KEY (wallet, mint)
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS wallet_pnl_last ON wallet_pnl (last_ts);
    `);
    this.s = {
      put: db.prepare(`INSERT INTO wallet_pnl (wallet, mint, sol_in, sol_out, first_ts, last_ts) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (wallet, mint) DO UPDATE SET sol_in = sol_in + excluded.sol_in, sol_out = sol_out + excluded.sol_out,
        first_ts = min(first_ts, excluded.first_ts), last_ts = max(last_ts, excluded.last_ts)`),
      group: db.prepare(`SELECT wallet, sum(sol_in) AS sin, sum(CASE WHEN sol_out > 0 THEN sol_out - sol_in ELSE 0 END) AS pnl,
        sum(CASE WHEN sol_out > 0 THEN (sol_out - sol_in) * pow(0.5, (? - last_ts) / ?) ELSE 0 END) AS score,
        sum(sol_out > 0) AS sold, sum(sol_out > sol_in) AS wins, max(last_ts) AS last,
        sum(CASE WHEN sol_out > 0 AND sol_in > 0 THEN min(${PNL.rMax}, (sol_out - sol_in) / sol_in) ELSE 0 END) AS rs,
        sum(CASE WHEN sol_out > 0 AND sol_in > 0 THEN pow(min(${PNL.rMax}, (sol_out - sol_in) / sol_in), 2) ELSE 0 END) AS rs2,
        sum(sol_out > 0 AND sol_in > 0) AS rn,
        sum(sol_out > 0 AND sol_in >= ${CROWD.inSol}) AS xs, sum(sol_out > sol_in AND sol_in >= ${CROWD.inSol}) AS xw
        FROM wallet_pnl WHERE wallet > ? GROUP BY wallet ORDER BY wallet LIMIT ?`),
      // Deletes go a few thousand rows at a time so no one statement holds the write lock for long.
      old: db.prepare("DELETE FROM wallet_pnl WHERE (wallet, mint) IN (SELECT wallet, mint FROM wallet_pnl WHERE last_ts < ? LIMIT ?)"),
      // Dust goes one hour of last_ts at a time: a cut-only filter rescanned every old non-dust row per chunk (6M rows,
      // a minute under the write lock on 3 Dec), which starved the main thread's writes until it fell over.
      dust: db.prepare(
        "DELETE FROM wallet_pnl WHERE (wallet, mint) IN (SELECT wallet, mint FROM wallet_pnl WHERE last_ts >= ? AND last_ts < ? AND sol_in + sol_out < ? LIMIT ?)",
      ),
      first: db.prepare("SELECT min(last_ts) AS t FROM wallet_pnl"),
      cap: db.prepare("DELETE FROM wallet_pnl WHERE (wallet, mint) IN (SELECT wallet, mint FROM wallet_pnl WHERE last_ts <= ? LIMIT ?)"),
      count: db.prepare("SELECT count(*) AS n FROM wallet_pnl"),
    };
  }

  /** One trade on the hot path: a Map lookup and four additions. */
  fill(wallet: string, mint: string, sol: number, isBuy: boolean, ts: number): void {
    if (!(sol >= PNL.minSol)) return;
    this.stats.fills++;
    const k = `${wallet}:${mint}`;
    let p = this.pending.get(k);
    if (!p) {
      if (this.pending.size >= PNL.maxPending) {
        this.stats.dropped++;
        return;
      }
      p = { i: 0, o: 0, f: ts, l: ts };
      this.pending.set(k, p);
    }
    if (isBuy) p.i += sol;
    else p.o += sol;
    if (ts < p.f) p.f = ts;
    if (ts > p.l) p.l = ts;
  }

  get queued(): number {
    return this.pending.size;
  }

  /** Takes the pending pairs out as plain arrays (for postMessage), leaving the map empty. */
  drain(): PnlRows | null {
    if (!this.pending.size) return null;
    const keys: string[] = [];
    const nums = new Float64Array(this.pending.size * 4);
    let j = 0;
    for (const [k, p] of this.pending) {
      keys.push(k);
      nums[j++] = r4(p.i);
      nums[j++] = r4(p.o);
      nums[j++] = p.f;
      nums[j++] = p.l;
    }
    this.pending = new Map();
    return { keys, nums };
  }

  /** Writes rows [from, to) of a drained batch in one transaction. */
  writeRows(rows: PnlRows, from = 0, to = rows.keys.length): number {
    if (!this.db) throw new Error("wallet ledger has no store here");
    const t0 = performance.now();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (let i = from; i < to; i++) {
        const k = rows.keys[i]!;
        const at = k.indexOf(":");
        this.s.put!.run(k.slice(0, at), k.slice(at + 1), rows.nums[i * 4]!, rows.nums[i * 4 + 1]!, rows.nums[i * 4 + 2]!, rows.nums[i * 4 + 3]!);
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    this.stats.flushed += to - from;
    this.stats.flushMsMax = Math.max(this.stats.flushMsMax, Math.round(performance.now() - t0));
    return to - from;
  }

  /** Writes the pending pairs in one transaction. */
  flush(): number {
    const rows = this.drain();
    return rows ? this.writeRows(rows) : 0;
  }

  /**
   * Drops old, dust and over-the-cap pairs, `chunk` rows per statement (each its own short transaction), awaiting
   * `pause` between statements so another connection's writes get the lock in between.
   */
  async prune(
    now = Date.now(),
    maxRows: number = PNL.maxRows,
    opts: { chunk?: number; pause?: () => Promise<void> } = {},
  ): Promise<{ old: number; dust: number; capped: number }> {
    const chunk = opts.chunk ?? 500;
    const pause = opts.pause ?? (() => Promise.resolve());
    const drain = async (st: StatementSync, limit: number, ...args: number[]) => {
      let n = 0;
      while (n < limit) {
        const c = Number(st.run(...args, Math.min(chunk, limit - n)).changes);
        n += c;
        if (c < chunk) break;
        await pause();
      }
      return n;
    };
    const old = await drain(this.s.old!, Infinity, now - PNL.keepMs);
    const dustCut = now - PNL.dustAfterMs;
    let dust = 0;
    // A day of overlap: pairs written late with an older last_ts are still caught.
    let from = this.dustDone != null ? this.dustDone - DUST_OVERLAP_MS : ((this.s.first!.get() as { t: number | null }).t ?? dustCut);
    while (from < dustCut) {
      const to = Math.min(from + DUST_WINDOW_MS, dustCut);
      dust += await drain(this.s.dust!, Infinity, from, to, PNL.dustSol);
      from = to;
      this.dustDone = to;
      await pause();
    }
    let capped = 0;
    const over = this.rows() - maxRows;
    if (over > 0) {
      const cut = this.db!.prepare("SELECT last_ts FROM wallet_pnl ORDER BY last_ts LIMIT 1 OFFSET ?").get(over - 1) as { last_ts: number } | undefined;
      if (cut) capped = await drain(this.s.cap!, over, cut.last_ts);
    }
    return { old, dust, capped };
  }

  rows(): number {
    return Number((this.s.count!.get() as { n: number }).n);
  }

  /**
   * Scores every wallet in chunks (a pause between chunks) and returns the top list: operators out, one wallet per
   * cluster (the best one; the others counted as linked).
   */
  async score(now = Date.now(), deps: SmartDeps = {}, opts: { top?: number; minSold?: number; book?: (wallet: string, sold: number, wins: number) => void } = {}): Promise<SmartList> {
    const minSold = opts.minSold ?? PNL.minSold;
    const top = opts.top ?? PNL.top;
    const keep: SmartWallet[] = [];
    let after = "";
    let scanned = 0;
    let noisy = 0;
    for (;;) {
      const rows = this.s.group!.all(now, PNL.halfLifeMs, after, PNL.chunk) as Array<{ wallet: string; sin: number; pnl: number; score: number; sold: number; wins: number; last: number; rs: number; rs2: number; rn: number; xs: number; xw: number }>;
      if (!rows.length) break;
      after = rows[rows.length - 1]!.wallet;
      scanned += rows.length;
      for (const r of rows) {
        // The crowd signal's wallet book (crowd.ts) comes from the same pass.
        if (opts.book && Number(r.xs) >= CROWD.minSold) opts.book(r.wallet, Number(r.xs), Number(r.xw));
        if (Number(r.sold) < minSold || !(r.score > 0)) continue;
        const q = steadiness(Number(r.rs), Number(r.rs2), Number(r.rn));
        if (!q || q.t < PNL.tMin || q.sd >= PNL.sdMax) {
          noisy++;
          continue;
        }
        keep.push({ wallet: r.wallet, score: r4(r.score), realizedSol: r4(r.pnl), sold: Number(r.sold), wins: Number(r.wins), solIn: r4(r.sin), lastTs: Number(r.last), meanR: r4(q.mean), sdR: r4(q.sd), tStat: r4(q.t), linked: 0 });
      }
      // Only the best few times the list size need be kept while scanning.
      if (keep.length > top * 20) {
        keep.sort((a, b) => b.score - a.score);
        keep.length = top * 10;
      }
      await new Promise<void>((r) => setImmediate(r));
    }
    keep.sort((a, b) => b.score - a.score);
    let clusters: Map<string, string | null> | null = null;
    if (deps.clustersOf && keep.length) {
      const ws = keep.slice(0, top * 10).map((w) => w.wallet);
      const cs = await deps.clustersOf(ws);
      clusters = new Map(ws.map((w, i) => [w, cs[i] ?? null]));
    }
    const out: SmartWallet[] = [];
    const seen = new Map<string, SmartWallet>();
    let operators = 0;
    let linked = 0;
    for (const w of keep) {
      if (out.length >= top) break;
      if (deps.isOperator?.(w.wallet)) {
        operators++;
        continue;
      }
      const c = (clusters ? clusters.get(w.wallet) : deps.clusterOf?.(w.wallet)) ?? null;
      const first = c ? seen.get(c) : undefined;
      if (first) {
        first.linked++;
        linked++;
        continue;
      }
      if (c) seen.set(c, w);
      out.push(w);
    }
    return { at: now, minSold, halfLifeDays: PNL.halfLifeMs / 86_400_000, scanned, excluded: { operators, linked, noisy }, wallets: out };
  }
}

/** The list as served, kept in a file next to the data so a restart serves yesterday's until today's is built. */
export class SmartWallets {
  private list: SmartList | null = null;
  private readonly file: string | null;
  constructor(file: string | null = null) {
    this.file = file;
    if (file && existsSync(file)) {
      try {
        this.list = JSON.parse(readFileSync(file, "utf8")) as SmartList;
      } catch {
        this.list = null;
      }
    }
  }

  get current(): SmartList | null {
    return this.list;
  }

  /** Reads the file again: the worker that scores wrote a new list. */
  reload(): void {
    if (!this.file || !existsSync(this.file)) return;
    try {
      this.list = JSON.parse(readFileSync(this.file, "utf8")) as SmartList;
    } catch {
      /* keep the list held */
    }
  }

  set(list: SmartList): void {
    this.list = list;
    if (!this.file) return;
    writeFileSync(`${this.file}.tmp`, JSON.stringify(list));
    renameSync(`${this.file}.tmp`, this.file);
  }
}

/** Mean, spread and t-stat of per-coin returns from their sum, sum of squares and count; null under two coins or no spread. */
export function steadiness(sum: number, sum2: number, n: number): { mean: number; sd: number; t: number } | null {
  if (!(n >= 2)) return null;
  const mean = sum / n;
  const sd = Math.sqrt(Math.max(0, (sum2 - n * mean * mean) / (n - 1)));
  if (!(sd > 0)) return mean > 0 ? { mean, sd: 0, t: Infinity } : null;
  return { mean, sd, t: mean / (sd / Math.sqrt(n)) };
}
