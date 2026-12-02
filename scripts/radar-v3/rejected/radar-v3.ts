import { readFileSync } from "node:fs";

/**
 * Radar v3 (fitted 2 Dec 2026, scripts/radar-v3): a gradient-boosted model on our own minute-five reading of every
 * pump.fun launch (191,580 launches, 13-30 Nov), asking whether the cap after minute five reaches twice the
 * minute-five cap. Checked out of time before it shipped: fitted on 13-25 Nov, its top 20 a day on 26 Nov - 1 Dec,
 * replayed as real trades on CoinGecko's minute candles (buy at minute six, half off at 1.5x and 2x, 15% trailing stop,
 * 40% stop, 1% fee each way and slippage): +10.2% a trade over 95 trades, against -1.4% for the radar it replaces
 * and -9.7% for random live launches (scripts/radar-v3/trade-check.mjs).
 *
 * The trees are plain numbers in radar-v3.json; this file walks them. Missing inputs follow each split's learned side.
 */

interface Model {
  fit: string;
  features: string[];
  baseline: number;
  trees: Array<Array<[feature: number, threshold: number, left: number, right: number, value: number, leaf: number, missingLeft: number]>>;
  cut: number;
  strongCut: number;
  perDay: number;
}

const MODEL = JSON.parse(readFileSync(new URL("./radar-v3.json", import.meta.url), "utf8")) as Model;
export const V3_FIT = MODEL.fit;
export const V3_CUT = MODEL.cut;

/** What the model reads, from the minute-five mark row. */
export interface V3Row {
  createdAt: number;
  buyers?: number | null;
  buys?: number | null;
  sells?: number | null;
  curveSol?: number | null;
  graduated?: boolean | null;
  creatorSoldPct?: number | null;
  bundlers?: number | null;
  bundlersHeldPct?: number | null;
  bundlersPeakPct?: number | null;
  bundledSol?: number | null;
  solIn?: number | null;
  top5BuyingPct?: number | null;
  earlyHeldPct?: number | null;
  churnPct?: number | null;
  score?: number | null;
  verdict?: string | null;
}

const num = (v: number | null | undefined) => (v == null || !Number.isFinite(v) ? NaN : v);

export function v3Features(x: V3Row): Record<string, number> {
  const buyers = num(x.buyers);
  const buys = num(x.buys);
  const sells = num(x.sells);
  const curve = num(x.curveSol);
  return {
    m5_buyers: buyers,
    m5_curve: curve,
    m5_buys: buys,
    m5_sells: sells,
    m5_creatorSoldPct: num(x.creatorSoldPct),
    m5_bundlers: num(x.bundlers),
    m5_bundlersHeldPct: num(x.bundlersHeldPct),
    m5_bundlersPeakPct: num(x.bundlersPeakPct),
    m5_bundledSol: num(x.bundledSol),
    m5_top5BuyingPct: num(x.top5BuyingPct),
    m5_earlyHeldPct: num(x.earlyHeldPct),
    m5_churnPct: num(x.churnPct),
    m5_score: num(x.score),
    m5_verdict: x.verdict === "avoid" ? 2 : x.verdict === "caution" ? 1 : 0,
    sol_per_buyer: num(x.solIn) / Math.max(Number.isFinite(buyers) ? buyers : 1, 1),
    sell_ratio: sells / Math.max((Number.isFinite(buys) ? buys : 0) + (Number.isFinite(sells) ? sells : 0), 1),
    log_cap5: Math.log((30 + Math.max(0, Number.isFinite(curve) ? curve : 0)) ** 2 / 32.19),
    hour: Math.floor(x.createdAt / 3_600_000) % 24,
  };
}

/** The raw score (log-odds) for a vector in the model's feature order. */
export function v3Raw(v: number[]): number {
  let s = MODEL.baseline;
  for (const tree of MODEL.trees) {
    let i = 0;
    for (;;) {
      const n = tree[i]!;
      if (n[5]) {
        s += n[4];
        break;
      }
      const x = v[n[0]]!;
      i = Number.isNaN(x) ? (n[6] ? n[2] : n[3]) : x <= n[1] ? n[2] : n[3];
    }
  }
  return s;
}

/** The chance the model gives, and whether it clears the cut that keeps about `perDay` launches a day. */
/** In plain words, what the model saw at minute five: the facts it leans on most, as they stood. */
export function v3Reasons(x: V3Row): string[] {
  const out: string[] = [];
  const cap = (30 + Math.max(0, x.curveSol ?? 0)) ** 2 / 32.19;
  if (x.buyers != null) out.push(`${x.buyers} buyers by minute five`);
  if (x.solIn != null) out.push(`${Math.round(x.solIn)} SOL in, ${Math.round(cap)} SOL cap`);
  if (x.top5BuyingPct != null && x.top5BuyingPct <= 40) out.push(`buying spread out: the top 5 buyers took ${x.top5BuyingPct}%`);
  if (x.creatorSoldPct === 0) out.push("dev has not sold");
  else if (x.creatorSoldPct != null && x.creatorSoldPct >= 50) out.push(`dev sold ${x.creatorSoldPct}% already`);
  if (x.earlyHeldPct != null && x.earlyHeldPct >= 40) out.push(`early buyers still hold ${x.earlyHeldPct}%`);
  return out.slice(0, 4);
}

export function v3Score(x: V3Row): { p: number; raw: number; pick: boolean; strong: boolean } | null {
  if (x.graduated) return null; // graduated by minute five: the curve no longer says the cap, never in the fit
  const f = v3Features(x);
  const raw = v3Raw(MODEL.features.map((k) => f[k] ?? NaN));
  return { p: 1 / (1 + Math.exp(-raw)), raw, pick: raw >= MODEL.cut, strong: raw >= MODEL.strongCut };
}

/** The check rows written with the model: the evaluator must match the fit to six decimals. */
export function v3SelfCheck(): number {
  const check = (MODEL as unknown as { check: Array<{ x: Array<number | null>; raw: number }> }).check;
  return Math.max(0, ...check.map((c) => Math.abs(v3Raw(c.x.map((v) => (v == null ? NaN : v))) - c.raw)));
}
