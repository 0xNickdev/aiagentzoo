import type { DatabaseSync } from "node:sqlite";

/**
 * The per-trade record of radar candidates from minute five to minute twenty, for bot "staircase" pumps (price
 * climbing in many tiny near-identical steps from the same few wallets, like $Zhaki). The tape keeps a small ring for
 * the ~60 candidates a day only (flagged when the radar fires at minute five; the tape keeps no per-trade history
 * before that), hands it over at minute twenty, and the worker writes it to history.db for 14 days.
 *
 * Memory: a ring holds at most 3,000 trades in typed arrays (~40 bytes a trade plus the wallet string, shared with the
 * tape's buyer map), ~150 KB at the cap, a few MB with every live candidate full. Disk: a busy candidate runs 300-1,500
 * trades in those 15 minutes; ~60 a day x ~800 x ~120 bytes with the index is ~6 MB a day, ~80 MB at the 14-day cap.
 */

export const TRADES_CAP = 3_000;
export const TRADES_KEEP_MS = 14 * 24 * 3_600_000;

export interface TradeRow {
  /** ms after launch. */
  ms: number;
  wallet: string;
  buy: boolean;
  sol: number;
  tokens: number;
  /** Price after the trade, SOL per token (the curve's when on the curve, the trade's own on a pool). */
  price: number;
}

/** pump.fun's curve: 30 virtual SOL and 1.073B virtual tokens at the start, constant product. */
const CURVE_K = 30 * 1_073_000_000;
export const curvePrice = (curveSol: number) => ((30 + curveSol) * (30 + curveSol)) / CURVE_K;

/** A fixed-size ring of trades; the oldest drop once it is full. */
export class TradeRing {
  private readonly ms: Float64Array;
  private readonly sol: Float32Array;
  private readonly tok: Float64Array;
  private readonly price: Float64Array;
  private readonly buy: Uint8Array;
  private readonly wallet: string[];
  private n = 0;
  private head = 0;
  readonly cap: number;
  constructor(cap = TRADES_CAP) {
    this.cap = cap;
    this.ms = new Float64Array(cap);
    this.sol = new Float32Array(cap);
    this.tok = new Float64Array(cap);
    this.price = new Float64Array(cap);
    this.buy = new Uint8Array(cap);
    this.wallet = new Array(cap);
  }
  push(ms: number, wallet: string, buy: boolean, sol: number, tokens: number, price: number): void {
    const i = this.head;
    this.ms[i] = ms;
    this.wallet[i] = wallet;
    this.buy[i] = buy ? 1 : 0;
    this.sol[i] = sol;
    this.tok[i] = tokens;
    this.price[i] = price;
    this.head = (i + 1) % this.cap;
    if (this.n < this.cap) this.n++;
  }
  get size(): number {
    return this.n;
  }
  rows(): TradeRow[] {
    const out: TradeRow[] = [];
    const start = this.n < this.cap ? 0 : this.head;
    for (let k = 0; k < this.n; k++) {
      const i = (start + k) % this.cap;
      out.push({ ms: this.ms[i]!, wallet: this.wallet[i]!, buy: this.buy[i] === 1, sol: this.sol[i]!, tokens: this.tok[i]!, price: this.price[i]! });
    }
    return out;
  }
}

export interface Staircase {
  /** 30 s windows between minute 5 and 20 with trades. */
  windows: number;
  /** Windows with a small positive return (0 < r <= 5%) and no down move inside. */
  up: number;
  /** Variance of the per-window log returns. */
  retVar: number;
  /** Longest run of consecutive up windows. */
  longestUp: number;
  /** Share of buys (count) by the 10 busiest buying wallets. */
  top10Buys: number;
  /** Buy-size coefficient of variation, per buy. */
  sizeCv: number;
  /** Share of buys in the three most common size buckets (one significant figure), per buy. */
  sizeTop3: number;
  /** Coefficient of variation of the time between buys. */
  gapCv: number;
  buyers: number;
  trades: number;
  buys: number;
  /** Deepest fall from a running peak, 0..1. */
  maxDd: number;
  /** Price at the end over the start of the span. */
  rise: number;
  /** The rule fired: a label line only. */
  fired: boolean;
}

export const STAIRS = { fromMs: 5 * 60_000, toMs: 20 * 60_000, windowMs: 30_000, stepMax: 0.05, upWindows: 20, retVar: 0.0005, top10: 0.6 } as const;

const cv = (xs: number[]) => {
  if (xs.length < 2) return 0;
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  if (m <= 0) return 0;
  const v = xs.reduce((a, b) => a + (b - m) * (b - m), 0) / xs.length;
  return Math.sqrt(v) / m;
};
const r3 = (v: number) => Math.round(v * 1000) / 1000;
const r6 = (v: number) => Number(v.toPrecision(3));

/** The staircase features of one coin's trades (ms after launch, any order). Null with under 30 trades in the span. */
export function staircaseOf(all: TradeRow[], o: { fromMs?: number; toMs?: number } = {}): Staircase | null {
  const from = o.fromMs ?? STAIRS.fromMs;
  const to = o.toMs ?? STAIRS.toMs;
  const tr = all.filter((t) => t.ms >= from && t.ms <= to && t.price > 0).sort((a, b) => a.ms - b.ms);
  if (tr.length < 30) return null;
  const nW = Math.ceil((to - from) / STAIRS.windowMs);
  // Per window: the price before it (last trade of an earlier window), its last price, and whether any trade fell.
  const lastP = new Array<number>(nW).fill(0);
  const down = new Array<boolean>(nW).fill(false);
  let prev = tr[0]!.price;
  for (const t of tr) {
    const w = Math.min(nW - 1, Math.floor((t.ms - from) / STAIRS.windowMs));
    if (t.price < prev * 0.9999) down[w] = true;
    lastP[w] = t.price;
    prev = t.price;
  }
  const rets: number[] = [];
  let open = tr[0]!.price;
  let windows = 0;
  let up = 0;
  let run = 0;
  let longestUp = 0;
  for (let w = 0; w < nW; w++) {
    const lp = lastP[w]!;
    if (!lp) {
      run = 0;
      continue;
    }
    windows++;
    const r = lp / open - 1;
    rets.push(Math.log(lp / open));
    if (r > 0 && r <= STAIRS.stepMax && !down[w]) {
      up++;
      run++;
      longestUp = Math.max(longestUp, run);
    } else run = 0;
    open = lp;
  }
  const mr = rets.reduce((a, b) => a + b, 0) / (rets.length || 1);
  const retVar = rets.reduce((a, b) => a + (b - mr) * (b - mr), 0) / (rets.length || 1);
  const buys = tr.filter((t) => t.buy);
  const per = new Map<string, number>();
  for (const b of buys) per.set(b.wallet, (per.get(b.wallet) ?? 0) + 1);
  const top10 = [...per.values()].sort((a, b) => b - a).slice(0, 10).reduce((a, b) => a + b, 0);
  const buckets = new Map<string, number>();
  for (const b of buys) if (b.sol > 0) buckets.set(b.sol.toPrecision(1), (buckets.get(b.sol.toPrecision(1)) ?? 0) + 1);
  const top3 = [...buckets.values()].sort((a, b) => b - a).slice(0, 3).reduce((a, b) => a + b, 0);
  const gaps: number[] = [];
  for (let i = 1; i < buys.length; i++) gaps.push(buys[i]!.ms - buys[i - 1]!.ms);
  let peak = 0;
  let maxDd = 0;
  for (const t of tr) {
    peak = Math.max(peak, t.price);
    maxDd = Math.max(maxDd, 1 - t.price / peak);
  }
  const s: Staircase = {
    windows,
    up,
    retVar: r6(retVar),
    longestUp,
    top10Buys: buys.length ? r3(top10 / buys.length) : 0,
    sizeCv: r3(cv(buys.map((b) => b.sol))),
    sizeTop3: buys.length ? r3(top3 / buys.length) : 0,
    gapCv: r3(cv(gaps)),
    buyers: per.size,
    trades: tr.length,
    buys: buys.length,
    maxDd: r3(maxDd),
    rise: r3(tr[tr.length - 1]!.price / tr[0]!.price),
    fired: false,
  };
  s.fired = s.up >= STAIRS.upWindows && s.retVar <= STAIRS.retVar && s.top10Buys >= STAIRS.top10;
  return s;
}

export function ensureTrades(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS radar_trades (
      mint TEXT NOT NULL,
      i INTEGER NOT NULL,
      ms INTEGER NOT NULL,
      wallet TEXT NOT NULL,
      side INTEGER NOT NULL,
      sol REAL NOT NULL,
      price REAL NOT NULL,
      at INTEGER NOT NULL,
      PRIMARY KEY (mint, i)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS radar_trades_at ON radar_trades(at);
  `);
}

/** One coin's trades in one short transaction; side 1 is a buy. A coin written twice keeps the later rows. */
export function writeTrades(db: DatabaseSync, mint: string, at: number, rows: TradeRow[]): number {
  const st = db.prepare("INSERT OR REPLACE INTO radar_trades (mint,i,ms,wallet,side,sol,price,at) VALUES (?,?,?,?,?,?,?,?)");
  const xs = rows.slice(0, TRADES_CAP);
  db.exec("BEGIN IMMEDIATE");
  try {
    xs.forEach((t, i) => st.run(mint, i, Math.round(t.ms), t.wallet, t.buy ? 1 : 0, Math.round(t.sol * 1e6) / 1e6, Number(t.price.toPrecision(6)), at));
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return xs.length;
}

/** Drops rows older than the keep, a chunk per transaction; returns how many went. */
export function pruneTrades(db: DatabaseSync, now = Date.now(), chunk = 5_000, passes = Infinity): number {
  const pick = db.prepare("SELECT mint, i FROM radar_trades WHERE at < ? LIMIT ?");
  const del = db.prepare("DELETE FROM radar_trades WHERE mint=? AND i=?");
  let n = 0;
  for (let pass = 0; pass < passes; pass++) {
    const rows = pick.all(now - TRADES_KEEP_MS, chunk) as Array<{ mint: string; i: number }>;
    if (!rows.length) return n;
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const r of rows) del.run(r.mint, r.i);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    n += rows.length;
    if (rows.length < chunk) return n;
  }
  return n;
}

/**
 * The cap in SOL at `ms` after launch from the recorded trades: the price after the last trade at or before then,
 * times the 1B supply. Null when nothing traded in the record by then (the record starts at minute five).
 */
export function capAtMs(all: TradeRow[], ms: number): number | null {
  let best: TradeRow | null = null;
  for (const t of all) if (t.price > 0 && t.ms <= ms && (!best || t.ms >= best.ms)) best = t;
  return best ? Math.round(best.price * 1e9 * 10) / 10 : null;
}

/** A bump: a tiny buy and a sell by the same wallet within this long and under this much SOL each. */
export const BUMP = { gapMs: 2_000, maxSol: 0.05 } as const;

/**
 * Bump-bot activity: tiny buy and sell pairs by the same wallet a moment apart (the record has no slots, so
 * within two seconds stands in for the same slot). Bumps keep a coin on the front page; they move no price.
 */
export function bumpsOf(all: TradeRow[]): { pairs: number; wallets: number } {
  const by = new Map<string, TradeRow[]>();
  for (const t of all) if (t.sol > 0 && t.sol <= BUMP.maxSol) by.set(t.wallet, [...(by.get(t.wallet) ?? []), t]);
  let pairs = 0;
  let wallets = 0;
  for (const xs of by.values()) {
    xs.sort((a, b) => a.ms - b.ms);
    let n = 0;
    for (let i = 1; i < xs.length; i++) {
      const a = xs[i - 1]!;
      const b = xs[i]!;
      if (a.buy !== b.buy && b.ms - a.ms <= BUMP.gapMs) {
        n++;
        i++;
      }
    }
    pairs += n;
    if (n) wallets++;
  }
  return { pairs, wallets };
}
