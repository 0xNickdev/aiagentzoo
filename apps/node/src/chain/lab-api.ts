import type { DatabaseSync } from "node:sqlite";
import type { Lab } from "./lab.ts";
import { RUNG_SOL } from "./lab.ts";

/** What the answers below read: the lab's store and its counts. The Lab itself, or the read-only lab worker's own connection. */
export interface LabRead {
  db: DatabaseSync;
  counts(): Record<string, number>;
}

/**
 * What the lab answers, from lab.db only (CoinGecko's candles and our stored minute-five odds):
 *  - calibration: for each rung, launches bucketed by what our odds said, against how many passed the rung after minute
 *    five on CoinGecko's candles; coins CoinGecko never listed are reported, not hidden.
 *  - backtest: a rule-based strategy replayed candle by candle with a fee and slippage on every fill.
 */

let shared: Lab | null = null;
export const setLab = (l: Lab | null) => {
  shared = l;
};
export const labOf = () => shared;

const EDGES = [0, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.35, 0.5, 1.0001];

interface Row {
  mint: string;
  symbol: string;
  created_at: number;
  p: string;
  cap5_sol: number | null;
  buyers5: number;
  sol_usd: number;
  peak_usd: number | null;
  status: string;
}

export function calibration(lab: LabRead) {
  const rows = lab.db.prepare("SELECT mint, symbol, created_at, p, cap5_sol, buyers5, sol_usd, peak_usd, status FROM lab_coins WHERE status IN ('read', 'missing')").all() as unknown as Row[];
  // Coins sampled one in ten (fewer than ten buyers by minute five) weigh ten, so the totals stand for every launch.
  const w = (r: Row) => (r.buyers5 >= 10 ? 1 : 10);
  const rungs = RUNG_SOL.map((sol, k) => {
    const bins = EDGES.slice(1).map((to, i) => ({ from: EDGES[i]!, to: Math.min(1, to), n: 0, w: 0, sumP: 0, hits: 0 }));
    for (const r of rows) {
      const p = (JSON.parse(r.p) as number[])[k] ?? 0;
      const b = bins.find((x) => p >= x.from && p < x.to) ?? bins[bins.length - 1]!;
      // A coin CoinGecko never listed did not pass anything: dead coins count against us, not out of the sample.
      const hit = (r.peak_usd ?? 0) >= sol * r.sol_usd ? 1 : 0;
      b.n++;
      b.w += w(r);
      b.sumP += p * w(r);
      b.hits += hit * w(r);
    }
    const all = bins.reduce((a, b) => ({ w: a.w + b.w, hits: a.hits + b.hits }), { w: 0, hits: 0 });
    return {
      capSol: sol,
      base: all.w ? Math.round((all.hits / all.w) * 10_000) / 10_000 : null,
      bins: bins.filter((b) => b.n).map((b) => ({ from: b.from, to: b.to, coins: b.n, predicted: Math.round((b.sumP / b.w) * 10_000) / 10_000, actual: Math.round((b.hits / b.w) * 10_000) / 10_000 })),
      auc: aucOf(rows.map((r) => ({ p: (JSON.parse(r.p) as number[])[k] ?? 0, y: (r.peak_usd ?? 0) >= sol * r.sol_usd ? 1 : 0, w: w(r) }))),
      // The harder test: only launches with 10 or more buyers by minute five. Telling a dead launch from a live one is
      // easy; telling which live launch runs is what a trader needs.
      aucCrowded: aucOf(rows.filter((r) => r.buyers5 >= 10).map((r) => ({ p: (JSON.parse(r.p) as number[])[k] ?? 0, y: (r.peak_usd ?? 0) >= sol * r.sol_usd ? 1 : 0, w: 1 }))),
      misses: missesOf(rows, k, sol),
    };
  });
  const counts = lab.counts();
  // SOL in dollars for the page's labels: the median of the days the coins were read on.
  const usd = rows.map((r) => r.sol_usd).sort((a, b) => a - b);
  return { source: "CoinGecko onchain OHLCV (minute candles, first 24 h)", solUsd: usd.length ? usd[Math.floor(usd.length / 2)]! : null, coins: rows.length, listed: counts.read ?? 0, notListed: counts.missing ?? 0, queued: counts.queued ?? 0, since: rows.length ? rows.reduce((a, r) => Math.min(a, r.created_at), Infinity) : null, rungs };
}

/**
 * The honest misses on a rung: the coins our odds liked most that never passed it, and the ones they liked least that
 * did. Shown beside the calibration so a reader sees where the model is wrong, not just its averages.
 */
function missesOf(rows: Row[], k: number, sol: number) {
  const scored = rows.map((r) => {
    const p = (JSON.parse(r.p) as number[])[k] ?? 0;
    const line = sol * r.sol_usd;
    return { mint: r.mint, symbol: r.symbol, at: r.created_at, p, lineUsd: Math.round(line), peakUsd: r.peak_usd ? Math.round(r.peak_usd) : null, listed: r.status === "read", hit: (r.peak_usd ?? 0) >= line };
  });
  // A ticker farm launches one name dozens of times; it is one miss with a count, not six rows of the same name.
  const named = new Map<string, number>();
  for (const x of scored) if (x.symbol) named.set(x.symbol, (named.get(x.symbol) ?? 0) + 1);
  const pick = (xs: typeof scored) => {
    const seen = new Set<string>();
    const out = [];
    for (const { hit: _h, ...x } of xs) {
      const key = x.symbol || x.mint;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ ...x, launches: named.get(x.symbol) ?? 1 });
      if (out.length === 6) break;
    }
    return out;
  };
  return {
    likedButFailed: pick(scored.filter((x) => !x.hit).sort((a, b) => b.p - a.p)),
    doubtedButPassed: pick(scored.filter((x) => x.hit).sort((a, b) => a.p - b.p)),
  };
}

/**
 * Every graded launch as one row for the page's field: its odds on each line, how far it got (peak over each line, so
 * the page can tell passed from failed on any line) and whether CoinGecko listed it. Compact arrays, one per coin:
 * [mint, symbol, p0, p1, p2, p3, peakUsd / solUsd (SOL), listed 1 or 0, buyers5 >= 10 ? 1 : 10 (its weight)].
 */
export function field(lab: LabRead) {
  const rows = lab.db.prepare("SELECT mint, symbol, p, buyers5, sol_usd, peak_usd, status FROM lab_coins WHERE status IN ('read', 'missing')").all() as unknown as Row[];
  const r4 = (x: number) => Math.round(x * 10_000) / 10_000;
  return {
    lines: RUNG_SOL,
    coins: rows.map((r) => {
      const p = JSON.parse(r.p) as number[];
      return [r.mint, r.symbol.slice(0, 16), r4(p[0] ?? 0), r4(p[1] ?? 0), r4(p[2] ?? 0), r4(p[3] ?? 0), r.peak_usd ? Math.round(r.peak_usd / r.sol_usd) : 0, r.status === "read" ? 1 : 0, r.buyers5 >= 10 ? 1 : 10];
    }),
  };
}

/**
 * A random sample of graded launches with everything the lab stored for them, so anyone with their own CoinGecko key
 * can read the same coins again and check every peak (scripts/lab-verify.ts).
 */
export function sample(lab: LabRead, n: number) {
  const rows = lab.db
    .prepare("SELECT mint, symbol, created_at, p, cap5_sol, buyers5, sol_usd, peak_usd, status FROM lab_coins WHERE status IN ('read', 'missing') ORDER BY random() LIMIT ?")
    .all(Math.max(1, Math.min(500, Math.floor(n)))) as unknown as Row[];
  return rows.map((r) => ({ mint: r.mint, symbol: r.symbol, createdAt: r.created_at, p: JSON.parse(r.p) as number[], cap5Sol: r.cap5_sol, buyers5: r.buyers5, solUsd: r.sol_usd, peakUsd: r.peak_usd, listed: r.status === "read" }));
}

export interface Screen {
  /** Our odds on a line (index into RUNG_SOL) at minute five, at least. */
  rung: number;
  minP: number;
  /** SOL traded (in and out) by minute five, at least. */
  minVolSol: number;
  /** Leave out launches our verdict said avoid at minute five, launches by a serial dumper, and tickers launched five or more times. */
  notAvoid: boolean;
  noSerial: boolean;
  noClones: boolean;
  /** Only launches the crowd signal fired on at minute five (crowd.ts). */
  crowd?: boolean;
}

/**
 * The screener: launches that pass the chosen filters, how many of them passed each market-cap line on CoinGecko's
 * candles against every launch, and the replay of a strategy on them before and after costs.
 */
export function screen(lab: LabRead, f: Screen, s: Strategy, opts: { list?: boolean } = {}) {
  const rows = lab.db
    .prepare("SELECT c.mint, c.symbol, c.p, c.buyers5, c.sol_usd, c.peak_usd, m.verdict, m.sol_in, m.sol_out, m.serial, k.fired FROM lab_coins c LEFT JOIN lab_marks m USING (mint) LEFT JOIN lab_crowd k USING (mint) WHERE c.status IN ('read', 'missing')")
    .all() as unknown as Array<Row & { verdict: string | null; sol_in: number | null; sol_out: number | null; serial: number | null; fired: number | null }>;
  const named = new Map<string, number>();
  for (const r of rows) if (r.symbol) named.set(r.symbol, (named.get(r.symbol) ?? 0) + 1);
  const w = (r: Row) => (r.buyers5 >= 10 ? 1 : 10);
  const passes = (r: (typeof rows)[number]) => {
    if (((JSON.parse(r.p) as number[])[f.rung] ?? 0) < f.minP) return false;
    if (f.minVolSol > 0 && (r.sol_in ?? 0) + (r.sol_out ?? 0) < f.minVolSol) return false;
    if (f.notAvoid && r.verdict === "avoid") return false;
    if (f.noSerial && r.serial) return false;
    if (f.noClones && (named.get(r.symbol) ?? 0) >= 5) return false;
    if (f.crowd && !r.fired) return false;
    return true;
  };
  const kept = rows.filter(passes);
  const keptSet = new Set(kept.map((r) => r.mint));
  const rate = (xs: typeof rows, sol: number) => {
    const tw = xs.reduce((a, r) => a + w(r), 0);
    return tw ? Math.round((xs.reduce((a, r) => a + ((r.peak_usd ?? 0) >= sol * r.sol_usd ? w(r) : 0), 0) / tw) * 10_000) / 10_000 : null;
  };
  const marked = rows.filter((r) => r.verdict != null).length;
  return {
    filters: f,
    launches: rows.length,
    withMinuteFive: marked,
    withCrowd: rows.filter((r) => r.fired != null).length,
    kept: kept.length,
    keptShare: rows.length ? Math.round((kept.reduce((a, r) => a + w(r), 0) / rows.reduce((a, r) => a + w(r), 0)) * 10_000) / 10_000 : 0,
    lines: RUNG_SOL.map((sol) => ({ lineSol: sol, kept: rate(kept, sol), all: rate(rows, sol) })),
    replay: backtest(lab, { ...s, minP: 0 }, (m) => keptSet.has(m), opts),
  };
}

/** Weighted AUC: the chance a coin that passed is ranked above one that did not. */
function aucOf(xs: Array<{ p: number; y: number; w: number }>): number | null {
  const s = [...xs].sort((a, b) => a.p - b.p);
  let negW = 0;
  let sum = 0;
  let posW = 0;
  for (let i = 0; i < s.length; ) {
    let j = i;
    let pw = 0;
    let nw = 0;
    while (j < s.length && s[j]!.p === s[i]!.p) {
      if (s[j]!.y) pw += s[j]!.w;
      else nw += s[j]!.w;
      j++;
    }
    sum += pw * (negW + nw / 2);
    negW += nw;
    posW += pw;
    i = j;
  }
  return posW && negW ? Math.round((sum / (posW * negW)) * 1000) / 1000 : null;
}

export interface Strategy {
  /** Which coins: minimum odds on a rung (index into RUNG_SOL) at minute five. */
  rung: number;
  minP: number;
  /** Entry this many minutes after launch, at that candle's close. */
  entryMin: number;
  /** Take profit in steps: sell `part` of the position at `x` times the entry. */
  takeProfit: Array<{ x: number; part: number }>;
  /** Sell the rest at this fraction below entry, or after `maxHoldMin`. */
  stop: number;
  maxHoldMin: number;
  /** Optional trailing stop: once in profit, sell the rest when a low falls this fraction under the highest high since entry. */
  trail?: number;
  /** Size per trade in SOL, the fee per fill and slippage modelled as size / (pool depth) on a constant-product pool. */
  sizeSol: number;
  feePct: number;
  /** Priority fee or tip paid on every fill, SOL (a fixed cost, so it weighs more on small trades). */
  tipSol?: number;
}

/**
 * The default rule. The 15% trailing stop is there because it held on both halves of the record when it was chosen
 * (2 Dec, screened launches, entry at minute 5: older half -9.7% -> -1.9% after costs, newer half -10.7% -> -1.7%);
 * wider trails and no take-profit fitted one half only (scripts/regrade/manage.mjs).
 */
export const DEFAULT_STRATEGY: Strategy = { rung: 1, minP: 0.1, entryMin: 5, takeProfit: [{ x: 1.5, part: 0.5 }, { x: 2, part: 0.5 }], stop: 0.4, maxHoldMin: 360, sizeSol: 0.5, feePct: 1.25, tipSol: 0.002, trail: 0.15 };

/**
 * Where a stop sells inside a one-minute candle whose low broke it. A pump.fun dump is often one large sell that jumps
 * straight past the stop, so the stop's own price is the best case, not the fill (it used to be booked there, which
 * made a tight stop look like the best rule). Opened below the stop: the open. Closed below it: the close, the dump
 * went through. Only a wick that came back above the stop fills at the stop.
 */
export function fillBelow(level: number, c: { o: number; c: number }): number {
  if (c.o <= level) return c.o;
  if (c.c < level) return c.c;
  return level;
}

export function backtest(lab: LabRead, s: Strategy, keep: (mint: string) => boolean = () => true, opts: { list?: boolean } = {}) {
  const rows = lab.db.prepare("SELECT mint, symbol, created_at, p, sol_usd, status FROM lab_coins WHERE status IN ('read', 'missing')").all() as unknown as Row[];
  const candles = lab.db.prepare("SELECT t, o, h, l, c FROM lab_candles WHERE mint = ? ORDER BY t");
  const trades: Array<{ mint: string; symbol: string; launchedAt: number; entryUsd: number; pnlPct: number; grossPct: number; exit: string; heldMin: number }> = [];
  let noMarket = 0;
  let notListed = 0;
  const tipShare = (s.tipSol ?? 0) / s.sizeSol;
  for (const r of rows) {
    const p = (JSON.parse(r.p) as number[])[s.rung] ?? 0;
    if (p < s.minP || !keep(r.mint)) continue;
    // A launch CoinGecko never listed died before it had a pool anyone priced: it counts as a trade that hit its stop,
    // not as one that never happened (skipping them made every rule look better than it was, 17 Dec).
    if (r.status === "missing") {
      notListed++;
      const net = (1 - s.stop) * (1 - s.feePct / 100) ** 2 - 2 * tipShare;
      trades.push({ mint: r.mint, symbol: r.symbol, launchedAt: r.created_at, entryUsd: 0, pnlPct: Math.round((net - 1) * 1000) / 10, grossPct: Math.round(-s.stop * 1000) / 10, exit: "not on CoinGecko", heldMin: 0 });
      continue;
    }
    const cs = candles.all(r.mint) as Array<{ t: number; o: number; h: number; l: number; c: number }>;
    const born = Math.floor(r.created_at / 1000);
    const entryIdx = cs.findIndex((c) => c.t >= born + s.entryMin * 60);
    // No candle at entry: CoinGecko had nothing to buy into, so no trade (counted below).
    if (entryIdx < 0) continue;
    const e = cs[entryIdx]!;
    const entry = e.c;
    // Slippage on a constant-product pool: pump.fun's cap in SOL is reserve^2 / 32.19, so the SOL reserve at the entry
    // cap is sqrt(cap x 32.19), and a buy of size S moves the price by about S / reserve.
    const capSol = entry / r.sol_usd;
    // Under the curve's starting cap there is no market to buy into (CoinGecko prices a drained curve below it).
    if (capSol < 30) {
      noMarket++;
      continue;
    }
    const depthSol = Math.max(1, Math.sqrt(capSol * 32.19));
    const slip = s.sizeSol / depthSol;
    let left = 1;
    let got = 0;
    let exit = "timeout";
    let held = 0;
    // Where a timeout sells: the close of the last candle read, not the day's last candle.
    let lastClose = entry;
    // The trailing stop follows highs from candles already closed, so a candle never trails its own wick.
    let high = entry;
    // A copy per trade: a step taken on one coin must not be spent for the next.
    const steps = s.takeProfit.map((x) => ({ ...x })).sort((a, b) => a.x - b.x);
    for (let i = entryIdx + 1; i < cs.length && left > 0; i++) {
      const c = cs[i]!;
      held = (c.t - e.t) / 60;
      if (c.l <= entry * (1 - s.stop)) {
        got += left * (fillBelow(entry * (1 - s.stop), c) / entry);
        left = 0;
        exit = "stop";
        break;
      }
      for (const st of steps) {
        if (left > 0 && c.h >= entry * st.x && st.part > 0) {
          const part = Math.min(left, st.part);
          got += part * st.x;
          left -= part;
          st.part = 0;
          exit = "take profit";
        }
      }
      if (s.trail && left > 0 && high > entry) {
        const level = high * (1 - s.trail);
        if (level > entry * (1 - s.stop) && c.l <= level) {
          got += left * (fillBelow(level, c) / entry);
          left = 0;
          exit = "trailing stop";
          break;
        }
      }
      high = Math.max(high, c.h);
      lastClose = c.c;
      if (held >= s.maxHoldMin) break;
    }
    if (left > 0) got += left * (lastClose / entry);
    // Costs: the fee on both fills and slippage paid in, and again out.
    const net = got * (1 - slip) * (1 - s.feePct / 100) / (1 + slip) * (1 - s.feePct / 100) - 2 * tipShare;
    trades.push({ mint: r.mint, symbol: r.symbol, launchedAt: r.created_at, entryUsd: Math.round(entry), pnlPct: Math.round((net - 1) * 1000) / 10, grossPct: Math.round((got - 1) * 1000) / 10, exit, heldMin: Math.round(held) });
  }
  const n = trades.length;
  const wins = trades.filter((t) => t.pnlPct > 0).length;
  const mean = n ? trades.reduce((a, t) => a + t.pnlPct, 0) / n : 0;
  const sorted = [...trades].sort((a, b) => a.pnlPct - b.pnlPct);
  // Before costs: the price move alone, for a reader who sets their own fee and size.
  const gross = [...trades].map((t) => t.grossPct).sort((a, b) => a - b);
  return {
    strategy: s,
    trades: n,
    noMarket,
    notListed,
    // The mean without the best 1% of trades: a rule whose average lives on a few lottery tickets shows it here.
    meanWithoutTop1Pct: n >= 100 ? Math.round((sorted.slice(0, n - Math.ceil(n / 100)).reduce((a, t) => a + t.pnlPct, 0) / (n - Math.ceil(n / 100))) * 10) / 10 : null,
    beforeCosts: n ? { meanPct: Math.round((gross.reduce((a, b) => a + b, 0) / n) * 10) / 10, medianPct: gross[Math.floor(n / 2)]!, winRate: Math.round((gross.filter((g) => g > 0).length / n) * 1000) / 10 } : null,
    winRate: n ? Math.round((wins / n) * 1000) / 10 : null,
    meanPct: Math.round(mean * 10) / 10,
    medianPct: n ? sorted[Math.floor(n / 2)]!.pnlPct : null,
    worstPct: n ? sorted[0]!.pnlPct : null,
    bestPct: n ? sorted[n - 1]!.pnlPct : null,
    exits: trades.reduce<Record<string, number>>((a, t) => ((a[t.exit] = (a[t.exit] ?? 0) + 1), a), {}),
    sample: sorted.slice(-5).reverse().concat(sorted.slice(0, 5)),
    // Every trade by how it ended, after costs and before: the shape a mean hides (most stop out, a few pay for them).
    dist: { edges: DIST_EDGES, net: binOf(trades.map((t) => t.pnlPct)), gross: binOf(gross) },
    // Each UTC day of launches on its own: whether a rule held day after day, or one good day carried it.
    byDay: dayOf(trades),
    // The worst and best before costs too, so the range follows the costs switch.
    worstGrossPct: n ? gross[0]! : null,
    bestGrossPct: n ? gross[n - 1]! : null,
    // Every trade, oldest launch first, when asked for (the Lab's full list and CSV): at most LIST_MAX.
    ...(opts.list ? { list: [...trades].sort((a, b) => a.launchedAt - b.launchedAt).slice(-LIST_MAX) } : {}),
  };
}

/** Trades grouped by the UTC day of their launch: count, mean after and before costs. */
function dayOf(trades: Array<{ launchedAt: number; pnlPct: number; grossPct: number }>) {
  const m = new Map<string, { n: number; net: number; gross: number; won: number }>();
  for (const t of trades) {
    const d = new Date(t.launchedAt).toISOString().slice(0, 10);
    const g = m.get(d) ?? { n: 0, net: 0, gross: 0, won: 0 };
    g.n++;
    g.net += t.pnlPct;
    g.gross += t.grossPct;
    if (t.pnlPct > 0) g.won++;
    m.set(d, g);
  }
  return [...m.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([day, g]) => ({ day, trades: g.n, meanPct: Math.round((g.net / g.n) * 10) / 10, grossPct: Math.round((g.gross / g.n) * 10) / 10, winRate: Math.round((g.won / g.n) * 1000) / 10 }));
}

/** The most trades a full list returns: the newest launches when there are more. */
export const LIST_MAX = 5_000;

/** Bucket edges for the trade distribution, in percent: a loss band per quarter, then wider winners. */
export const DIST_EDGES = [-100, -75, -50, -25, 0, 25, 50, 100, 200];
function binOf(xs: number[]): number[] {
  const out = new Array<number>(DIST_EDGES.length).fill(0);
  for (const x of xs) {
    let i = DIST_EDGES.length - 1;
    while (i > 0 && x < DIST_EDGES[i]!) i--;
    out[i]!++;
  }
  return out;
}
