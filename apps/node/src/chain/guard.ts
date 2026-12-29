import type { PumpTape } from "./pump.ts";

/**
 * Guard: the coins a trader holds, watched for the moves that come before the price falls. North reads each coin's
 * state off the tape; whoever sends the alerts (the bot) keeps a small memo per coin and asks guardStep what changed.
 * Each alert fires once per step crossed, so a dev who sells 10%, then 60%, then everything is three messages, not
 * one every poll.
 *
 * What it reads, all from trades the tape saw:
 * - the dev: share of their own bought tokens sold;
 * - bundlers: wallets that bought in blocks of four or more, what they hold now against the most they held;
 * - the first five seconds: snipers and the launch bundle, what they still hold of what they took;
 * - the dev's crew and ring wallets (bought early on this dev's other launches, or sniped together elsewhere);
 * - the money: SOL in the bonding curve, or in the pool after graduation, against its best.
 */

export interface GuardState {
  mint: string;
  symbol: string;
  at: number;
  ageMin: number;
  graduated: boolean;
  /** Share of the dev's own bought tokens sold, 0..1; null when the dev never bought. */
  devSold: number | null;
  /** Of the supply: what bundlers hold now and held at most. */
  bundlersHeld: number;
  bundlersPeak: number;
  /** Of the supply: what the first-five-seconds wallets took, and still hold. */
  earlyShare: number | null;
  earlyHeld: number | null;
  /** Of the supply, what the dev's crew and ring wallets hold now; null when the launch was not read. */
  crewHeld: number | null;
  curveSol: number | null;
  poolSol: number | null;
  poolPeak: number | null;
  drained: boolean;
}

export function guardStateOf(tape: PumpTape, mint: string, now = Date.now()): GuardState | null {
  const o = tape.outline(mint);
  const f = tape.facts(mint, now);
  if (!o || !f) return null;
  return {
    mint,
    symbol: o.symbol,
    at: now,
    ageMin: f.ageMin,
    graduated: f.graduated,
    devSold: f.creatorSold,
    bundlersHeld: f.bundlersHeld ?? 0,
    bundlersPeak: f.bundlersPeak ?? 0,
    earlyShare: f.earlyShare ?? null,
    earlyHeld: f.earlyHeld ?? null,
    crewHeld: f.crewHeld ?? null,
    curveSol: f.curveSol,
    poolSol: f.poolSol,
    poolPeak: ((p) => (p === null ? null : Math.round(p * 1000) / 1000))(tape.poolPeakOf(mint)),
    drained: Boolean(f.drained),
  };
}

export type GuardKind = "dev" | "bundlers" | "early" | "crew" | "curve" | "pool";

export interface GuardAlert {
  kind: GuardKind;
  /** 1 a warning, 2 get ready, 3 it is happening. */
  level: 1 | 2 | 3;
  text: string;
}

/** What one watcher has already been told about one coin, and the bests seen since it started watching. */
export interface GuardMemo {
  steps: Partial<Record<GuardKind, number>>;
  crewMax: number;
  curveMax: number;
}

/** Below these the group is too small for its exit to move the price: no alert. */
export const GUARD_MIN = {
  /** Bundlers that held at least 5% of the supply at their peak. */
  bundlersPeak: 0.05,
  /** First-second wallets that took at least 5%. */
  earlyShare: 0.05,
  /** A crew holding at least 2%. */
  crew: 0.02,
  /** A curve or pool with at least this much SOL at its best. */
  sol: 10,
};

/** The step a share has reached: 0 none, then one per threshold passed. */
const stepOf = (x: number, cuts: number[]) => cuts.filter((c) => x >= c).length;
const pct = (x: number) => `${Math.round(x * 100)}%`;
const sol = (x: number) => (x >= 100 ? x.toFixed(0) : x.toFixed(1));

/**
 * Compares a coin's state with what the watcher was told before. The first call only sets the memo: what happened
 * before someone started watching is in the x-ray, not in an alert.
 */
export function guardStep(memo: GuardMemo | undefined, s: GuardState): { memo: GuardMemo; alerts: GuardAlert[] } {
  const steps: Partial<Record<GuardKind, number>> = {};
  const alerts: GuardAlert[] = [];
  const crewMax = Math.max(memo?.crewMax ?? 0, s.crewHeld ?? 0);
  const curveMax = Math.max(memo?.curveMax ?? 0, s.graduated ? 0 : (s.curveSol ?? 0));

  const said = (kind: GuardKind, step: number, line: (step: number) => GuardAlert | null) => {
    steps[kind] = Math.max(step, memo?.steps[kind] ?? 0);
    if (memo && step > (memo.steps[kind] ?? 0)) {
      const a = line(step);
      if (a) alerts.push(a);
    }
  };

  if (s.devSold !== null) {
    said("dev", stepOf(s.devSold, [0.01, 0.5, 0.9]), (k) => ({
      kind: "dev",
      level: k as 1 | 2 | 3,
      text: k === 1 ? `the dev started selling: ${pct(s.devSold!)} of their bag` : k === 2 ? `the dev sold ${pct(s.devSold!)} of their bag` : `the dev is out: sold ${pct(s.devSold!)}`,
    }));
  }

  if (s.bundlersPeak >= GUARD_MIN.bundlersPeak) {
    const out = 1 - s.bundlersHeld / s.bundlersPeak;
    said("bundlers", stepOf(out, [0.25, 0.5, 0.9]), (k) => ({
      kind: "bundlers",
      level: k as 1 | 2 | 3,
      text: `bundlers sold ${pct(out)} of their bag: they held ${pct(s.bundlersPeak)} of the supply, now ${pct(s.bundlersHeld)}`,
    }));
  }

  if (s.earlyShare !== null && s.earlyHeld !== null && s.earlyShare >= GUARD_MIN.earlyShare) {
    const out = Math.max(0, 1 - s.earlyHeld / s.earlyShare);
    said("early", stepOf(out, [0.5, 0.9]), (k) => ({
      kind: "early",
      level: (k + 1) as 2 | 3,
      text: `the first-second wallets sold ${pct(out)} of what they took (${pct(s.earlyShare!)} of the supply)`,
    }));
  }

  if (crewMax >= GUARD_MIN.crew && s.crewHeld !== null) {
    const out = 1 - s.crewHeld / crewMax;
    said("crew", stepOf(out, [0.5, 0.9]), (k) => ({
      kind: "crew",
      level: (k + 1) as 2 | 3,
      text: `wallets tied to the dev sold ${pct(out)}: they held ${pct(crewMax)} of the supply, now ${pct(s.crewHeld!)}`,
    }));
  }

  if (!s.graduated && s.curveSol !== null && curveMax >= GUARD_MIN.sol) {
    const out = 1 - s.curveSol / curveMax;
    said("curve", stepOf(out, [0.3, 0.6]), (k) => ({
      kind: "curve",
      level: (k + 1) as 2 | 3,
      text: `the curve lost ${pct(out)} of its SOL since you started watching: ${sol(curveMax)} → ${sol(s.curveSol!)} SOL`,
    }));
  }

  if (s.graduated && s.poolSol !== null && (s.poolPeak ?? 0) >= GUARD_MIN.sol) {
    const out = 1 - s.poolSol / s.poolPeak!;
    said("pool", s.drained ? 3 : stepOf(out, [0.3, 0.6]), (k) => ({
      kind: "pool",
      level: (k === 3 ? 3 : k + 1) as 2 | 3,
      text: k === 3 ? `the pool is drained: ${sol(s.poolPeak!)} → ${sol(s.poolSol!)} SOL` : `the pool lost ${pct(out)} of its SOL: ${sol(s.poolPeak!)} → ${sol(s.poolSol!)} SOL`,
    }));
  }

  return { memo: { steps, crewMax, curveMax }, alerts };
}
