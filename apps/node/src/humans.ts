import type { StateStore } from "@aiagentzoo/sdk";
import { CONTEST, type Exam, FOLLOWUP, type Followup, HUMANS, type OddsCall } from "./contest/exam.ts";
import { GAME_HOLD_MIN, HOLD_WATCH, HOLDER_MIN, type HoldWatch } from "./holders.ts";
import { type Outcome, skillOf, type Verdict } from "./agents/judgement.ts";
import { nightOf } from "./agents/nightWatch.ts";
import { ODDS_ID, ODDS_NAME, weekOf } from "./stats.ts";

/**
 * Humans vs the beaver, where the beaver is now the odds model. Every night holders sit the exam (contest/exam.ts):
 * the tokens the odds model answered when the exam was set. The next day the same re-check grades both. Weekly
 * standings put people and the odds model on one honest scale.
 */

const key = HUMANS.answers;
/**
 * The harder game (owner's rule, 7 Dec), from the week of 7 Dec on: a third answer, 2x (alive and at least double
 * the exam's price the next day); points with a cost for every wrong call, so guessing loses; more graded answers to
 * place; a million held all week. Weeks before keep the rules they were played under.
 */
export const GAME_V2_FROM = "2026-12-07";
/** A week's rank needs this many graded answers, with dead and living tokens among them. */
export const HUMAN_MIN_GRADED = 30;
export const HUMAN_MIN_SIDE = 5;
const OLD_MIN = { graded: 15, side: 2 };
/** Points: a right rug or alive +1, a right 2x +3, any wrong call -1, watch nothing. */
export const POINTS = { right: 1, run: 3, wrong: -1 } as const;
/** How many times the exam's price counts as 2x. */
export const RUN_X = 2;

export const HUMAN_ANSWERS = ["promising", "watch", "suspicious", "run"] as const;
export type HumanAnswer = (typeof HUMAN_ANSWERS)[number];
type Answers = Record<string, HumanAnswer>;
interface Tally {
  dead: number;
  deadRight: number;
  alive: number;
  aliveRight: number;
  points: number;
}

/** One answer's points against what the token did; null when it is not graded (watch, unknown, a 2x on an unread price). */
export function pointsOf(answer: HumanAnswer | Verdict, outcome: Outcome, x: number | null | undefined): number | null {
  if (answer === "watch" || outcome === "unknown") return null;
  if (answer === "suspicious") return outcome === "dead" ? POINTS.right : POINTS.wrong;
  if (answer === "promising") return outcome === "alive" ? POINTS.right : POINTS.wrong;
  if (outcome === "dead") return POINTS.wrong;
  if (x === null || x === undefined) return null;
  return x >= RUN_X ? POINTS.run : POINTS.wrong;
}

const addDays = (day: string, n: number) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const smoothed = (t: Tally) => ((t.deadRight + 1) / (t.dead + 2) + (t.aliveRight + 1) / (t.alive + 2)) / 2;

/** Records a holder's answers to tonight's exam; answers can change until the night ends. */
export async function submitAnswers(store: StateStore, wallet: string, raw: unknown, briefAt: string, now = Date.now()): Promise<{ ok: true; night: string; answered: number } | { ok: false; status: number; reason: string }> {
  const night = nightOf(now, briefAt);
  const exam = await store.get<Exam>(CONTEST.exam(night));
  if (!exam) return { ok: false, status: 409, reason: "tonight's exam is not set yet, try again later tonight" };
  const asked = new Set(exam.tokens.map((t) => t.mint));
  const answers: Answers = {};
  for (const a of Array.isArray(raw) ? raw : []) {
    const { mint, verdict } = (a ?? {}) as { mint?: unknown; verdict?: unknown };
    if (typeof mint === "string" && asked.has(mint) && HUMAN_ANSWERS.includes(verdict as HumanAnswer)) answers[mint] = verdict as HumanAnswer;
  }
  if (!Object.keys(answers).length) return { ok: false, status: 400, reason: "no answers to tonight's tokens" };
  const all = (await store.get<Record<string, Answers>>(key(night))) ?? {};
  all[wallet] = { ...(all[wallet] ?? {}), ...answers };
  await store.set(key(night), all);
  // From the first answer of the week the wallet holds to the week's end (holders.ts watchHolding).
  const week = weekOf(night);
  const watch = (await store.get<Record<string, HoldWatch>>(HOLD_WATCH(week))) ?? {};
  if (!watch[wallet]) {
    watch[wallet] = { since: now, checkedTo: now, min: null };
    await store.set(HOLD_WATCH(week), watch);
  }
  return { ok: true, night, answered: Object.keys(all[wallet]!).length };
}

async function weekTallies(store: StateStore, start: string) {
  const v2 = start >= GAME_V2_FROM;
  const holdMin = v2 ? GAME_HOLD_MIN : HOLDER_MIN;
  const humans = new Map<string, Tally>();
  // A wallet whose bag went under the minimum at any moment after its first answer of the week is out of that week.
  const watch = (await store.get<Record<string, HoldWatch>>(HOLD_WATCH(start))) ?? {};
  const judges = new Map<string, Tally>();
  for (let i = 0; i < 7; i++) {
    const night = addDays(start, i);
    const followup = await store.get<Followup>(FOLLOWUP(night));
    if (!followup) continue;
    // The balance each wallet held when the night was graded; a wallet under the line that morning sat the night for nothing.
    const held = (await store.get<Record<string, number>>(HUMANS.held(night))) ?? {};
    for (const [wallet, answers] of Object.entries((await store.get<Record<string, Answers>>(key(night))) ?? {})) {
      if (wallet in held && held[wallet]! < holdMin) continue;
      if (watch[wallet]?.outAt) continue;
      const t = humans.get(wallet) ?? { dead: 0, deadRight: 0, alive: 0, aliveRight: 0, points: 0 };
      for (const [mint, verdict] of Object.entries(answers)) {
        const seen = followup[mint];
        const outcome = seen?.outcome;
        if (outcome === "dead") {
          t.dead += 1;
          if (verdict === "suspicious") t.deadRight += 1;
        } else if (outcome === "alive") {
          t.alive += 1;
          if (verdict === "promising" || verdict === "run") t.aliveRight += 1;
        }
        t.points += pointsOf(verdict, outcome ?? "unknown", seen?.x) ?? 0;
      }
      humans.set(wallet, t);
    }
    // The baseline: the odds model's answers on the same exam, recorded when it was set.
    const odds = (await store.get<OddsCall[]>(CONTEST.odds(night))) ?? [];
    if (odds.length) {
      const t = judges.get(ODDS_ID) ?? { dead: 0, deadRight: 0, alive: 0, aliveRight: 0, points: 0 };
      for (const c of odds) {
        const outcome = followup[c.mint]?.outcome;
        t.points += pointsOf(c.verdict, outcome ?? "unknown", followup[c.mint]?.x) ?? 0;
        if (outcome === "dead") {
          t.dead += 1;
          if (c.verdict === "suspicious") t.deadRight += 1;
        } else if (outcome === "alive") {
          t.alive += 1;
          if (c.verdict === "promising") t.aliveRight += 1;
        }
      }
      judges.set(ODDS_ID, t);
    }
  }
  const rank = (m: Map<string, Tally>, minGraded: number, minSide: number) =>
    [...m.entries()]
      .map(([id, t]) => ({ id, ...t, graded: t.dead + t.alive, score: smoothed(t), skill: skillOf(t), ranked: t.dead + t.alive >= minGraded && t.dead >= minSide && t.alive >= minSide }))
      // Placed by points from the harder game on; by balanced accuracy before it.
      .sort((a, b) => Number(b.ranked) - Number(a.ranked) || (v2 ? b.points - a.points : 0) || b.score - a.score || b.graded - a.graded);
  return { humans: rank(humans, v2 ? HUMAN_MIN_GRADED : OLD_MIN.graded, v2 ? HUMAN_MIN_SIDE : OLD_MIN.side), judges: rank(judges, 0, 0) };
}

/** Tonight's exam, the caller's answers, this week's standings against the odds model, and last week's top three. */
export async function humansView(store: StateStore, briefAt: string, wallet: string | null, now = Date.now()) {
  const night = nightOf(now, briefAt);
  const exam = await store.get<Exam>(CONTEST.exam(night));
  const mine = wallet ? (((await store.get<Record<string, Answers>>(key(night))) ?? {})[wallet] ?? {}) : {};
  const start = weekOf(night);
  const week = await weekTallies(store, start);
  const last = await weekTallies(store, addDays(start, -7));
  const odds = week.judges.find((j) => j.id === ODDS_ID);
  const baseline = odds ? { name: ODDS_NAME, score: odds.score, skill: odds.skill, graded: odds.graded, points: odds.points } : null;
  const short = (w: string) => `${w.slice(0, 4)}…${w.slice(-4)}`;
  return {
    night,
    exam: exam?.tokens ?? [],
    mine,
    rules: { minGraded: HUMAN_MIN_GRADED, minSide: HUMAN_MIN_SIDE, holdMin: GAME_HOLD_MIN, heldAtGrading: true, heldAllWeek: true, points: POINTS, runX: RUN_X },
    // The caller's own hold this week: when the bag went under the minimum, if it did.
    hold: wallet ? await holdOf(store, start, wallet) : null,
    week: { start, end: addDays(start, 6), endsAt: `${addDays(start, 7)}T00:00:00Z` },
    // The bar people play against. bestJudge is the same row under its old name, for clients built for the nursery.
    baseline,
    bestJudge: baseline,
    standings: week.humans.slice(0, 25).map((r) => ({ ...r, id: short(r.id), you: r.id === wallet })),
    lastWeekTop: last.humans.filter((r) => r.ranked).slice(0, 3).map((r) => ({ wallet: short(r.id), score: r.score, graded: r.graded, points: r.points })),
  };
}


async function holdOf(store: StateStore, week: string, wallet: string) {
  const w = ((await store.get<Record<string, HoldWatch>>(HOLD_WATCH(week))) ?? {})[wallet];
  return w ? { since: w.since, checkedTo: w.checkedTo, min: w.min, outAt: w.outAt ?? null } : null;
}
