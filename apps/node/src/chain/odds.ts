/**
 * The odds: what the first five minutes of a pump.fun launch say about the rest of it, as probabilities instead of a
 * label. Two logistic models fitted on 34,183 pump.fun launches (launched 24 to 48 hours before 2026-10-28, features as
 * they stood five minutes in, trained on the older half, checked on the newer):
 *
 * - run: the market cap climbs past 85 SOL (the line the zoo calls alive) after minute five. 2.7% of launches do.
 *   Ranking power on the held-out half: AUC 0.89, against 0.59 for the avoid/pass verdict alone. The top tenth by
 *   these odds ran 19.6% of the time.
 * - devDumps: a dev who has not dumped by minute five sells half the bag later. AUC 0.95.
 *
 * Checked forward on 2026-11-07, these same coefficients on 32,849 launches they never saw: run AUC 0.883, calibration
 * slope 0.98, top tenth ran 14.5%. Most of that is telling dead launches from live ones: among launches still trading
 * after minute five, run AUC 0.69, slope 0.57. devDumps' 0.95 counts devs already gone by minute five; among devs who
 * had not dumped, the case it is shown for, it is 0.82. scripts/calibrate/audit.py repeats this.
 *
 * They are odds, not advice: a 20% run still dies four times out of five. Refit by scripts/calibrate when the market
 * moves; the date below says which fit this is.
 */

export const ODDS_FIT = "2026-10-28";

export interface OddsInputs {
  /** Trades still coming in five minutes after the launch. */
  still5: boolean;
  dumped5: boolean;
  devSold5: boolean;
  priorLaunches: number;
  priorDumped: number;
  priorGraduated: number;
  launchShare: number;
  devShare: number;
  buyers1m: number;
  buyers5: number;
  insiders: boolean;
  wash: number;
  crew2: boolean;
  ring3: boolean;
  social: boolean;
  mayhem: boolean;
  funderExchange: boolean;
  funderMany: boolean;
  /** SOL traded (in plus out) by minute five, for the volume layer; null when the tape did not keep it. */
  vol5?: number | null;
}

type Vec = Record<string, number>;

const RUN = { intercept: -4.5509, coef: { still5: 1.0635, dumped5: -1.5096, devSold5: 0.2266, logPrior: -0.4692, priorDumpShare: -0.492, priorGrad: 0.5685, bundle15: -0.0634, launchShare: 3.6616, devShare: 11.2021, logB1: -0.4147, logB5: 0.6745, insiders: 0.4176, wash: -2.1802, crew2: 0.5282, ring3: -0.2193, social: 0.5938, mayhem: 0.8704, funderEx: 0.3672, funderMany: -0.0821 } as Vec };
const DEV_DUMPS = { intercept: -1.7451, coef: { still5: 1.7846, dumped5: -7.9006, devSold5: -0.8198, logPrior: -0.1203, priorDumpShare: 3.083, priorGrad: -0.0079, bundle15: -2.4286, launchShare: 2.9102, devShare: 4.0896, logB1: 0.057, logB5: 0.0481, insiders: -0.6629, wash: -1.6454, crew2: -0.7616, ring3: -1.6221, social: 0.1288, mayhem: -0.1446, funderEx: 0.0953, funderMany: 0.9752 } as Vec };
/**
 * Higher rungs (fitted 1 Dec 2026 on 33,813 pump.fun launches 24 to 48 hours old, same minute-five features, trained
 * on the older half): the cap passes 300 / 700 / 1,400 SOL (about $20K / $50K / $100K) after minute five. Held-out AUC
 * 0.82 / 0.85 / 0.84; top tenth predicted 15% / 13% / 12%, actual 17.5% / 15% / 13%. `base` is how often the average
 * launch did it. Each rung is capped at the one below, so the ladder never climbs.
 */
export const LADDER_FIT = "2026-12-01";
const LADDER: Array<{ capSol: number; base: number; intercept: number; coef: Vec }> = [
  { capSol: 300, base: 0.0197, intercept: -2.9643, coef: { still5: -0.4866, dumped5: -1.1017, devSold5: -0.8085, logPrior: -0.0326, priorDumpShare: -2.4565, priorGrad: 2.5784, bundle15: 0.3876, launchShare: 2.5898, devShare: 3.322, logB1: -0.3198, logB5: 0.4897, insiders: -0.2041, wash: -2.0834, crew2: 1.3607, ring3: 0.3486, social: 0.0146, mayhem: -0.6262, funderEx: 0.1666, funderMany: -0.6849 } as Vec },
  { capSol: 700, base: 0.0146, intercept: -2.9407, coef: { still5: -0.91, dumped5: -1.0993, devSold5: -0.7021, logPrior: -0.094, priorDumpShare: -2.9989, priorGrad: 3.0968, bundle15: 0.6418, launchShare: 3.1173, devShare: 3.64, logB1: -0.3303, logB5: 0.2708, insiders: 0.0093, wash: -1.1935, crew2: 0.4875, ring3: 0.1905, social: -0.1863, mayhem: -0.7748, funderEx: 0.2306, funderMany: -0.5478 } as Vec },
  { capSol: 1400, base: 0.0107, intercept: -2.8259, coef: { still5: -1.0676, dumped5: -0.6611, devSold5: -1.0858, logPrior: -0.1656, priorDumpShare: -2.7615, priorGrad: 3.475, bundle15: 1.3354, launchShare: 2.3719, devShare: 4.4552, logB1: -0.6819, logB5: 0.1226, insiders: -0.3523, wash: -0.2972, crew2: 0.573, ring3: -0.3393, social: -0.3267, mayhem: -0.7095, funderEx: 0.7986, funderMany: -0.9367 } as Vec },
];
/** The average launch, to say what moved the odds away from it. */
const MEAN: Vec = { still5: 0.2283, dumped5: 0.6233, devSold5: 0.6287, logPrior: 1.9437, priorDumpShare: 0.4461, priorGrad: 0.1293, bundle15: 0.1352, launchShare: 0.0495, devShare: 0.0336, logB1: 1.8012, logB5: 1.8887, insiders: 0.0027, wash: 0.0661, crew2: 0.0145, ring3: 0.0737, social: 0.0453, mayhem: 0.3766, funderEx: 0.216, funderMany: 0.2658 };
/** How often the average launch does it, for "N times the average". */
export const BASE_RUN = 0.027;

/** What each input says when it pushes the run odds, up or down. */
const SAYS: Record<string, [up: string, down: string]> = {
  still5: ["still trading five minutes in", "trading had stopped by minute five"],
  dumped5: ["the dev had not dumped by minute five", "the dev dumped in the first five minutes"],
  logPrior: ["the dev's first launch in two days", "the dev launched many coins before this one"],
  priorDumpShare: ["the dev's earlier coins were not dumped", "the dev dumped most of their earlier coins"],
  priorGrad: ["the dev graduated a coin before", ""],
  launchShare: ["much of the supply bought in the launch block", "little bought in the launch block"],
  devShare: ["the dev bought a big bag at launch", "the dev bought little or nothing"],
  logB5: ["many wallets bought in the first five minutes", "few wallets bought in the first five minutes"],
  wash: ["little churn", "much of the volume is the same wallets churning"],
  social: ["links an X account or Telegram", "no X or Telegram linked"],
  insiders: ["insiders still hold a quarter", ""],
};

const sigmoid = (z: number) => 1 / (1 + Math.exp(-z));

function vector(i: OddsInputs): Vec {
  return {
    still5: +i.still5,
    dumped5: +i.dumped5,
    devSold5: +i.devSold5,
    logPrior: Math.log1p(i.priorLaunches),
    priorDumpShare: i.priorDumped / (i.priorLaunches + 1),
    priorGrad: +(i.priorGraduated > 0),
    bundle15: +(i.launchShare >= 0.15),
    launchShare: Math.min(1, Math.max(0, i.launchShare)),
    devShare: Math.min(0.3, Math.max(0, i.devShare)),
    logB1: Math.log1p(i.buyers1m),
    logB5: Math.log1p(i.buyers5),
    insiders: +i.insiders,
    wash: i.wash,
    crew2: +i.crew2,
    ring3: +i.ring3,
    social: +i.social,
    mayhem: +i.mayhem,
    funderEx: +i.funderExchange,
    funderMany: +i.funderMany,
  };
}

const score = (m: { intercept: number; coef: Vec }, x: Vec) => sigmoid(Object.entries(m.coef).reduce((z, [k, w]) => z + w * (x[k] ?? 0), m.intercept));

export interface Odds {
  /** Chance the market cap climbs past 85 SOL after minute five, 0..1. */
  run: number;
  /** The run odds against the average launch's 2.7%. */
  vsAverage: number;
  /** Chance the dev still dumps, when they have not yet; null once they have. */
  devDumps: number | null;
  /** What moved the run odds most, the strongest first, each with its direction. */
  why: Array<{ says: string; up: boolean }>;
  /** The higher caps (SOL) and the chance of passing each after minute five, with the average launch's. */
  ladder: Array<{ capSol: number; p: number; base: number }>;
  /** Read as it stood five minutes in, or from what there is so far for a younger launch. */
  at: "5min" | "early";
  /**
   * Once it ran, or an hour on: what happened instead of what might. `ran` with the highest cap (SOL) and when; or
   * not yet, after `ageMin` minutes. The odds stay for the record of what they said.
   */
  settled?: { ran: true; peakSol: number; afterMin: number } | { ran: false; ageMin: number };
  /** The first line above its cap now, with the freshest read (live-odds.ts oddsAbove); null past the last line. */
  next?: { capSol: number; capUsd: number | null; p: number; read: "now" | "5min" | "early" } | null;
  /** The dev's side, once known: they dumped after minute five, or an hour on they still had not. */
  devSettled?: { dumped: boolean; ageMin: number };
  fit: string;
  /** The odds before the volume layer, as the models above give them: what the Odds Lab stores and refits the layer on. */
  raw?: { run: number; ladder: number[] };
  /** Set when the volume layer applied. */
  layer?: string;
  /**
   * The odds from where the coin stands now (minutes 10 to 30), on each line it has not passed yet: the minute-five
   * odds above stay as the record of what minute five said. A probability, not a buy signal (see CURVE_FIT).
   */
  fromHere?: FromHere;
}

/** What the curve layer reads: the coin's own minute candles (cap in SOL) up to now. */
export interface CurveNow {
  /** Minutes since launch. */
  minute: number;
  /** The last closed minute's close, its cap at minute five, and the highest high so far. */
  capSol: number;
  cap5Sol: number;
  highSol: number;
  /** Minutes since the last minute with a trade closed; minutes with a trade so far; of the last five. */
  quietMin: number;
  minutesTraded: number;
  recent5: number;
}

export interface FromHere {
  minute: number;
  lines: Array<{ capSol: number; p: number; passed: boolean }>;
  fit: string;
}

/**
 * The curve layer (fitted 5 Dec 2026, scripts/model/odds_curve.py, on 51,711 pump.fun launches the Odds Lab graded on
 * CoinGecko minute candles, 30 Nov - 4 Dec; checkpoints at minutes 10, 15, 20 and 30): the chance a coin still trading
 * passes each line from where it stands, given the minute-five odds as shown and its curve since: the cap now (the
 * curve level, arXiv 2602.14860), its rise from minute five, how far it is off its high, and how it trades.
 * P = sigmoid(b0 + lp5 * logit(p5) + logCap * ln(cap) + logRise5 * ln(cap / cap5) + logOffHigh * ln(high / cap)
 * + quietMin * quiet + logMinTraded * ln(1 + minutes traded) + recent5 * recent + logT * ln(minute)).
 * Out of time (fit on launches before 2 Dec 12:00, checked after, and the reverse), on coins still trading: AUC 0.72 ->
 * 0.86, 0.77 -> 0.88, 0.85 -> 0.94, 0.86 -> 0.95 (85 / 300 / 700 / 1,400 SOL) against the minute-five odds, Brier lower
 * on every line, calibration slope 0.5-0.8 -> 0.85-1.2. The minute-five odds said 39% on the 300 SOL line for coins
 * that passed it 8-9% of the time by minute 10-30; this says 43% where 37-40% did.
 * Not a trade signal: buying the top tenth by it at the checkpoint lost as much as buying by the minute-five odds
 * (-10% to -15% a trade after costs, both halves). It says where a coin is likely to go, not that the move pays.
 */
export const CURVE_FIT = "2026-12-05";
const CURVE_MIN = 10;
const CURVE_MAX = 30;
const CURVE: Array<{ capSol: number; b0: number; lp5: number; logCap: number; logRise5: number; logOffHigh: number; quietMin: number; logMinTraded: number; recent5: number; logT: number }> = [
  { capSol: 85, b0: -6.9538, lp5: 0.5092, logCap: 1.4326, logRise5: 1.4018, logOffHigh: -2.4454, quietMin: -0.0091, logMinTraded: 0.8489, recent5: 0.052, logT: -0.2503 },
  { capSol: 300, b0: -5.9464, lp5: 0.4338, logCap: 1.0414, logRise5: 0.0605, logOffHigh: -2.1286, quietMin: -0.1129, logMinTraded: 0.2232, recent5: -0.0466, logT: 0.2529 },
  { capSol: 700, b0: -7.5794, lp5: 0.4274, logCap: 1.3993, logRise5: 0.1172, logOffHigh: -2.087, quietMin: -0.1855, logMinTraded: -0.4504, recent5: -0.0091, logT: 0.6446 },
  { capSol: 1400, b0: -8.0714, lp5: 0.3561, logCap: 1.3825, logRise5: 0.0088, logOffHigh: -1.6194, quietMin: -0.2531, logMinTraded: -0.0593, recent5: -0.138, logT: 0.2921 },
];

/**
 * The odds from here, or null outside what the layer was fitted on: minutes 10 to 30, the coin still trading (a minute
 * with a trade closed in the last 10) at 30 SOL or more. `shown` is the minute-five odds per line as shown (the run,
 * then the ladder). A line already passed reads passed; a higher line is never above a lower one.
 */
export function fromHere(shown: number[], c: CurveNow): FromHere | null {
  if (c.minute < CURVE_MIN || c.minute > CURVE_MAX || c.quietMin > 10 || c.capSol < 30 || c.cap5Sol <= 0 || shown.length < CURVE.length) return null;
  const lg = (p: number) => {
    const q = Math.min(Math.max(p, 1e-4), 1 - 1e-4);
    return Math.log(q / (1 - q));
  };
  let cap = 1;
  const lines = CURVE.map((m, k) => {
    if (c.highSol >= m.capSol) return { capSol: m.capSol, p: 1, passed: true };
    const z = m.b0 + m.lp5 * lg(shown[k]!) + m.logCap * Math.log(c.capSol) + m.logRise5 * Math.log(Math.max(c.capSol, 1) / Math.max(c.cap5Sol, 1)) + m.logOffHigh * Math.log(Math.max(c.highSol, c.capSol) / c.capSol) + m.quietMin * c.quietMin + m.logMinTraded * Math.log1p(c.minutesTraded) + m.recent5 * c.recent5 + m.logT * Math.log(c.minute);
    cap = Math.min(cap, 1 / (1 + Math.exp(-z)));
    return { capSol: m.capSol, p: Math.round(cap * 1000) / 1000, passed: false };
  });
  return { minute: Math.round(c.minute), lines, fit: CURVE_FIT };
}

/**
 * The volume layer (refitted 5 Dec 2026 on 51,711 pump.fun launches graded on CoinGecko candles by the Odds Lab,
 * scripts/model/odds_volume.py; first fitted 2 Dec on 9,305): each line's odds recalibrated with the SOL traded by
 * minute five, the strongest signal the regrade found that the models above did not use. P = sigmoid(a + b * logit(p) +
 * c * log1p(vol5) * has + d * has), `has` = the launch had 10+ buyers by minute five (the launches the lab has a
 * minute-five mark for). Checked on the newest 30% (3-4 Dec): AUC 0.79 / 0.82 / 0.82 / 0.84 against 0.79 / 0.80 /
 * 0.79 / 0.79 for the odds alone; log loss a little below the 2 Dec fit on every line.
 */
export const LAYER_FIT = "2026-12-05";
const LAYER = [
  { capSol: 85, a: -1.3608, b: 0.4839, c: 0.7851, d: -2.6314 },
  { capSol: 300, a: -2.033, b: 0.5079, c: 0.7105, d: -2.0052 },
  { capSol: 700, a: -1.9545, b: 0.6026, c: 0.6509, d: -1.7336 },
  { capSol: 1400, a: -1.5066, b: 0.7095, c: 0.7334, d: -2.1325 },
];
const LAYER_MIN_BUYERS = 10;

export function layered(p: number, k: number, vol5: number, buyers5: number): number {
  const m = LAYER[k]!;
  const q = Math.min(Math.max(p, 1e-4), 1 - 1e-4);
  const has = buyers5 >= LAYER_MIN_BUYERS ? 1 : 0;
  const z = m.a + m.b * Math.log(q / (1 - q)) + m.c * Math.log1p(Math.max(0, vol5)) * has + m.d * has;
  return 1 / (1 + Math.exp(-z));
}

/** Past this age the odds are history: what happened is shown instead. */
export const SETTLED_AFTER_MIN = 60;

export function oddsOf(i: OddsInputs, at: Odds["at"], seen?: { peak: { sol: number; afterMin: number } | null; ageMin: number }): Odds {
  const x = vector(i);
  const run = score(RUN, x);
  // A younger launch is trading by definition, so that is no reason; Mayhem's double supply skews caps, so it is none either.
  const pushes = Object.keys(SAYS)
    .filter((k) => !(at === "early" && k === "still5"))
    .map((k) => ({ k, d: (RUN.coef[k] ?? 0) * ((x[k] ?? 0) - (MEAN[k] ?? 0)) }))
    .filter((p) => Math.abs(p.d) >= 0.15)
    .sort((a, b) => Math.abs(b.d) - Math.abs(a.d))
    .map((p) => ({ says: SAYS[p.k]![p.d > 0 ? 0 : 1], up: p.d > 0 }))
    .filter((p) => p.says)
    .slice(0, 4);
  const r3 = (v: number) => Math.round(v * 1000) / 1000;
  const rawLadder = ladderOf(x, run);
  const rawRun = r3(run);
  // The volume layer, when the minute-five volume is known: every line recalibrated, the ladder kept from climbing.
  let shownRun = rawRun;
  let shownLadder = rawLadder;
  if (i.vol5 != null) {
    shownRun = r3(layered(rawRun, 0, i.vol5, i.buyers5));
    let cap = shownRun;
    shownLadder = rawLadder.map((l, k) => {
      cap = Math.min(cap, layered(l.p, k + 1, i.vol5!, i.buyers5));
      return { ...l, p: r3(cap) };
    });
  }
  return {
    run: shownRun,
    vsAverage: Math.round((shownRun / BASE_RUN) * 10) / 10,
    ladder: shownLadder,
    raw: { run: rawRun, ladder: rawLadder.map((l) => l.p) },
    ...(i.vol5 != null ? { layer: LAYER_FIT } : {}),
    devDumps: i.dumped5 ? null : Math.round(score(DEV_DUMPS, x) * 100) / 100,
    why: pushes,
    at,
    fit: ODDS_FIT,
    ...(seen?.peak ? { settled: { ran: true as const, peakSol: seen.peak.sol, afterMin: seen.peak.afterMin } } : seen && seen.ageMin >= SETTLED_AFTER_MIN ? { settled: { ran: false as const, ageMin: seen.ageMin } } : {}),
  };
}

/** The rungs above the run odds, each no higher than the one below it. */
function ladderOf(x: Vec, run: number): Odds["ladder"] {
  let cap = run;
  return LADDER.map((m) => {
    cap = Math.min(cap, score(m, x));
    return { capSol: m.capSol, p: Math.round(cap * 1000) / 1000, base: m.base };
  });
}
