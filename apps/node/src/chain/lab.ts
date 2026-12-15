import { createReadStream, existsSync } from "node:fs";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";

/**
 * ZOO Odds Lab (built for Long Tail, Dec 2026): our minute-five odds graded on data that is not ours.
 *
 * For pump.fun launches a day to two old, the collector stores what our odds said at minute five (the run line and
 * the ladder) and then reads the coin's pools and minute candles from CoinGecko's onchain API, dead coins included.
 * Grading and backtests run on those candles only, so a mistake in our own stream cannot flatter our own record.
 *
 * Kept in its own file (lab.db): one row per coin, its CoinGecko pools, and its minute candles (USD market cap) for
 * the first day after launch, the window every grade and backtest reads.
 */

export const LAB = {
  /** Launches this old are read: old enough that most runs have happened, young enough that the tape still holds them. */
  minAgeMs: 24 * 3_600_000,
  maxAgeMs: 46 * 3_600_000,
  /** CoinGecko calls a minute: the Analyst plan allows 500, a margin is kept for the x-ray's own reads. */
  callsPerMin: 240,
  /** Coins read per run, every ten minutes: about 2.5 calls each at the pace above fill the ten minutes. LAB_PER_RUN
   * lowers it when the month's CoinGecko credits run short (launches not read before maxAgeMs are left ungraded). */
  perRun: Math.max(0, Number(process.env.LAB_PER_RUN ?? 500) || 0),
  /** Candles kept per coin: the first day. */
  windowSec: 24 * 3600,
} as const;

export const RUNG_SOL = [85, 300, 700, 1400] as const;

export interface LabCoin {
  mint: string;
  symbol: string;
  createdAt: number;
  /** Our odds at minute five, run line first, then the ladder. */
  p: number[];
  /** Our minute-five read for the backtests: cap in SOL, buyers by minute five. */
  cap5Sol: number | null;
  buyers5: number;
  /**
   * SOL in dollars, to turn the rungs and the entry (in SOL) into dollars. Queued with today's price, then replaced by
   * SOL's price at the coin's minute five (solAtLaunch) before the coin is graded.
   */
  solUsd: number;
}

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS lab_coins (
    mint TEXT PRIMARY KEY,
    symbol TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    p TEXT NOT NULL,
    cap5_sol REAL,
    buyers5 INTEGER NOT NULL,
    sol_usd REAL NOT NULL,
    read_at INTEGER,
    pools INTEGER,
    candles INTEGER,
    peak_usd REAL,
    peak_at INTEGER,
    last_usd REAL,
    status TEXT NOT NULL DEFAULT 'queued',
    sol_at_launch INTEGER NOT NULL DEFAULT 0
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS lab_coins_status ON lab_coins (status, created_at);
  CREATE INDEX IF NOT EXISTS lab_coins_symbol ON lab_coins (symbol);
  CREATE TABLE IF NOT EXISTS lab_marks (
    mint TEXT PRIMARY KEY,
    verdict TEXT,
    fee REAL,
    sol_in REAL,
    sol_out REAL,
    buyers INTEGER,
    serial INTEGER NOT NULL DEFAULT 0
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS lab_crowd (
    mint TEXT PRIMARY KEY,
    early INTEGER NOT NULL,
    experienced INTEGER NOT NULL,
    losers INTEGER NOT NULL,
    fired INTEGER NOT NULL
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS lab_candles (
    mint TEXT NOT NULL,
    t INTEGER NOT NULL,
    o REAL NOT NULL, h REAL NOT NULL, l REAL NOT NULL, c REAL NOT NULL, v REAL NOT NULL,
    PRIMARY KEY (mint, t)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS lab_pools (
    mint TEXT NOT NULL,
    pool TEXT NOT NULL,
    dex TEXT,
    reserve_usd REAL,
    PRIMARY KEY (mint, pool)
  ) WITHOUT ROWID;
`;

type Fetch = typeof fetch;
const CG = "https://pro-api.coingecko.com/api/v3/onchain/networks/solana";
/** Raydium's SOL/USDC pool, the deepest: SOL's price minute by minute. */
const SOL_USDC = "58oQChx4yWmvKdwLLZzBi4ChoCc2fqCUWBkwMihLYQo2";

export class Lab {
  readonly db: DatabaseSync;
  private readonly key: string;
  private readonly f: Fetch;
  private stamps: number[] = [];

  private readonly base: string;
  private readonly header: string;
  private readonly perMin: number;

  /** `demo`: a free CoinGecko Demo key (public API host, its own header, 30 calls a minute) instead of a paid one. */
  constructor(path: string, key: string, f: Fetch = fetch, opts: { demo?: boolean; callsPerMin?: number } = {}) {
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;");
    this.db.exec(SCHEMA);
    // Labs made before 4 Dec: their sol_usd is the price on the day they were queued, a day or two after launch.
    const cols = this.db.prepare("PRAGMA table_info(lab_coins)").all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === "sol_at_launch")) this.db.exec("ALTER TABLE lab_coins ADD COLUMN sol_at_launch INTEGER NOT NULL DEFAULT 0");
    // solAtLaunch looks for the few coins not yet priced at launch: without this it walked every coin (1.3 s on north).
    this.db.exec("CREATE INDEX IF NOT EXISTS lab_coins_sol_at ON lab_coins (sol_at_launch, created_at)");
    this.key = key;
    this.f = f;
    this.base = opts.demo ? CG.replace("pro-api.coingecko.com", "api.coingecko.com") : CG;
    this.header = opts.demo ? "x-cg-demo-api-key" : "x-cg-pro-api-key";
    this.perMin = opts.callsPerMin ?? (opts.demo ? 28 : LAB.callsPerMin);
  }

  has(mint: string): boolean {
    return Boolean(this.db.prepare("SELECT 1 FROM lab_coins WHERE mint = ?").get(mint));
  }

  queue(c: LabCoin): void {
    this.db
      .prepare("INSERT OR IGNORE INTO lab_coins (mint, symbol, created_at, p, cap5_sol, buyers5, sol_usd) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(c.mint, c.symbol.slice(0, 40), c.createdAt, JSON.stringify(c.p), c.cap5Sol, c.buyers5, c.solUsd);
  }

  /** Waits so the calls stay under the minute's budget. */
  private async pace(): Promise<void> {
    const now = Date.now();
    this.stamps = this.stamps.filter((t) => now - t < 60_000);
    if (this.stamps.length >= this.perMin) await new Promise((r) => setTimeout(r, 60_000 - (now - this.stamps[0]!) + 50));
    this.stamps.push(Date.now());
  }

  private async get<T>(path: string): Promise<{ status: number; body: T | null }> {
    await this.pace();
    const r = await this.f(`${this.base}${path}`, { headers: { [this.header]: this.key, accept: "application/json" }, signal: AbortSignal.timeout(15_000) }).catch(() => null);
    if (!r) return { status: 0, body: null };
    return { status: r.status, body: r.ok ? ((await r.json()) as T) : null };
  }

  /**
   * Sets each coin's SOL price to SOL's price at its minute five: the close of that five minutes on Solana's largest
   * SOL/USDC pool, from the same CoinGecko onchain candles as the coins. A launch's SOL lines and its entry are then
   * turned into dollars at the price of that moment, not at the price a day or two later when it was queued (SOL moved
   * between 63 and 73 dollars over the Lab's first week).
   */
  async solAtLaunch(limit = 50_000): Promise<number> {
    const rows = this.db.prepare("SELECT mint, created_at FROM lab_coins WHERE sol_at_launch = 0 ORDER BY created_at LIMIT ?").all(limit) as Array<{ mint: string; created_at: number }>;
    const set = this.db.prepare("UPDATE lab_coins SET sol_usd = ?, sol_at_launch = 1 WHERE mint = ?");
    let done = 0;
    for (let i = 0; i < rows.length; ) {
      // A page is 1,000 five-minute candles (83 hours): one call per 80 hours of launches.
      const from = rows[i]!.created_at;
      let j = i;
      while (j < rows.length && rows[j]!.created_at - from < 80 * 3_600_000) j++;
      const before = Math.floor(rows[j - 1]!.created_at / 1000) + 1200;
      const r = await this.get<{ data?: { attributes?: { ohlcv_list?: Array<[number, number, number, number, number, number]> } } }>(`/pools/${SOL_USDC}/ohlcv/minute?aggregate=5&limit=1000&currency=usd&token=base&before_timestamp=${before}`);
      if (r.status === 429 || r.status === 0) break;
      const close = new Map((r.body?.data?.attributes?.ohlcv_list ?? []).map(([t, , , , c]) => [t, c] as const));
      this.db.exec("BEGIN");
      for (let k = i; k < j; k++) {
        // The candle holding minute five; a missing one leaves the queued price, tried again next run.
        const t = Math.floor((rows[k]!.created_at + 300_000) / 300_000) * 300;
        const c = close.get(t) ?? close.get(t - 300);
        if (c && c > 0) (set.run(Math.round(c * 100) / 100, rows[k]!.mint), done++);
      }
      this.db.exec("COMMIT");
      i = j;
    }
    return done;
  }

  /**
   * Reads the queued coins old enough to grade: their pools and the first day of minute candles in USD market cap.
   * A coin CoinGecko has no pool for is kept as 'missing', never dropped: dead coins must count.
   */
  async read(now = Date.now(), limit: number = LAB.perRun): Promise<{ read: number; missing: number }> {
    await this.solAtLaunch();
    const rows = this.db.prepare("SELECT mint, created_at FROM lab_coins WHERE status = 'queued' AND created_at <= ? ORDER BY created_at LIMIT ?").all(now - LAB.minAgeMs, limit) as Array<{ mint: string; created_at: number }>;
    let read = 0;
    let missing = 0;
    for (const { mint, created_at } of rows) {
      const pools = await this.get<{ data: Array<{ attributes: { address: string; reserve_in_usd?: string; fdv_usd?: string; base_token_price_usd?: string }; relationships?: { dex?: { data?: { id?: string } } } }> }>(`/tokens/${mint}/pools?page=1`);
      if (pools.status === 429 || pools.status === 0) break; // the budget ran out: the rest wait for the next run
      const list = pools.body?.data ?? [];
      if (!list.length) {
        this.db.prepare("UPDATE lab_coins SET status = 'missing', read_at = ?, pools = 0 WHERE mint = ?").run(now, mint);
        missing++;
        continue;
      }
      // Market cap = price x supply; the supply is read from a pool's price and FDV (pump.fun's is fixed, Mayhem's double).
      const a0 = list[0]!.attributes;
      const supply = Number(a0.fdv_usd) > 0 && Number(a0.base_token_price_usd) > 0 ? Number(a0.fdv_usd) / Number(a0.base_token_price_usd) : 1e9;
      const by = new Map<number, [number, number, number, number, number]>();
      for (const p of list.slice(0, 3)) {
        this.db.prepare("INSERT OR REPLACE INTO lab_pools (mint, pool, dex, reserve_usd) VALUES (?, ?, ?, ?)").run(mint, p.attributes.address, p.relationships?.dex?.data?.id ?? null, Number(p.attributes.reserve_in_usd) || null);
        // The first day: candles before created_at + 24 h, read back from that moment.
        // A page holds 1,000 minutes and the day has 1,440: a coin that traded nearly every minute fills the first page
        // before reaching its launch, so the page before it is read too, or the busiest coins lose their first hours.
        let before = Math.floor((created_at + LAB.windowSec * 1000) / 1000);
        for (let page = 0; page < 2; page++) {
          const o = await this.get<{ data: { attributes: { ohlcv_list: Array<[number, number, number, number, number, number]> } } }>(`/pools/${p.attributes.address}/ohlcv/minute?aggregate=1&limit=1000&currency=usd&token=base&before_timestamp=${before}`);
          const list = o.body?.data.attributes.ohlcv_list ?? [];
          for (const [t, op, h, l, c, v] of list) {
            const had = by.get(t);
            // Two pools in one minute (the graduation): the busier one's candle.
            if (!had || v > had[4]) by.set(t, [op * supply, h * supply, l * supply, c * supply, v]);
          }
          const earliest = list.length ? Math.min(...list.map((x) => x[0])) : 0;
          if (list.length < 1000 || earliest <= Math.floor(created_at / 1000) + 60) break;
          before = earliest;
        }
      }
      const ins = this.db.prepare("INSERT OR REPLACE INTO lab_candles (mint, t, o, h, l, c, v) VALUES (?, ?, ?, ?, ?, ?, ?)");
      const after5 = Math.floor(created_at / 1000) + 300;
      let peak = 0;
      let peakAt = 0;
      let last = 0;
      let lastT = 0;
      this.db.exec("BEGIN");
      for (const [t, [op, h, l, c, v]] of by) {
        ins.run(mint, t, op, h, l, c, v);
        if (t >= after5 && h > peak) (peak = h), (peakAt = t);
        if (t > lastT) (lastT = t), (last = c);
      }
      this.db.exec("COMMIT");
      this.db.prepare("UPDATE lab_coins SET status = 'read', read_at = ?, pools = ?, candles = ?, peak_usd = ?, peak_at = ?, last_usd = ? WHERE mint = ?").run(now, list.length, by.size, peak || null, peakAt || null, last || null, mint);
      read++;
    }
    return { read, missing };
  }

  /**
   * What our own reading said at minute five, kept for the screener: the verdict, creator fees and SOL in and out (the
   * volume), buyers, and whether the dev was a serial dumper. Written when the minute-five mark is made.
   */
  mark(row: { mint: string; min: number; verdict?: string | null; creatorFeesSol?: number | null; solIn?: number | null; solOut?: number | null; buyers?: number | null; reasons?: string[] | null }): void {
    if (row.min !== 5) return;
    const serial = (row.reasons ?? []).some((r) => /this creator dumped \d+ of their|its dev dumped \d+ of/.test(r)) ? 1 : 0;
    this.db
      .prepare("INSERT OR REPLACE INTO lab_marks (mint, verdict, fee, sol_in, sol_out, buyers, serial) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(row.mint, row.verdict ?? null, row.creatorFeesSol ?? null, row.solIn ?? null, row.solOut ?? null, row.buyers ?? null, serial);
  }

  /** Fills lab_marks from the marks file once, for launches marked before the screener existed. */
  /** The crowd read at minute five (crowd.ts), for the screener's crowd filter. */
  crowd(mint: string, c: { early: number; experienced: number; losers: number }, fired: boolean): void {
    this.db.prepare("INSERT OR REPLACE INTO lab_crowd (mint, early, experienced, losers, fired) VALUES (?, ?, ?, ?, ?)").run(mint, c.early, c.experienced, c.losers, fired ? 1 : 0);
  }

  async backfillMarks(path: string, since: number): Promise<number> {
    if (!existsSync(path) || (this.db.prepare("SELECT count(*) AS n FROM lab_marks").get() as { n: number }).n > 0) return 0;
    let n = 0;
    this.db.exec("BEGIN");
    for await (const line of createInterface({ input: createReadStream(path) })) {
      if (!line.includes('"min":5,')) continue;
      try {
        const d = JSON.parse(line) as Parameters<Lab["mark"]>[0] & { createdAt?: number };
        if ((d.createdAt ?? 0) < since) continue;
        this.mark(d);
        if (++n % 2000 === 0) (this.db.exec("COMMIT"), this.db.exec("BEGIN"));
      } catch {
        /* a torn line */
      }
    }
    this.db.exec("COMMIT");
    return n;
  }

  counts(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const r of this.db.prepare("SELECT status, count(*) AS n FROM lab_coins GROUP BY status").all() as Array<{ status: string; n: number }>) out[r.status] = Number(r.n);
    return out;
  }
}
