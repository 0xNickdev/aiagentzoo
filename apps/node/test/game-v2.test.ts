import assert from "node:assert/strict";
import { test } from "node:test";
import { priceRefOf } from "../src/agents/judgement.ts";
import { CONTEST, drawExam } from "../src/contest/exam.ts";
import { regrade } from "../src/contest/regrade.ts";
import { humansView, pointsOf, submitAnswers } from "../src/humans.ts";
import { nightOf } from "../src/agents/nightWatch.ts";

/** The harder game (7 Dec): rug / alive / 2x, a point lost for every wrong call, close calls on the exam. */

test("points: right +1, right 2x +3, any wrong -1, watch and unread ungraded", () => {
  assert.equal(pointsOf("suspicious", "dead", null), 1);
  assert.equal(pointsOf("suspicious", "alive", 5), -1);
  assert.equal(pointsOf("promising", "alive", 1.1), 1);
  assert.equal(pointsOf("promising", "dead", null), -1);
  assert.equal(pointsOf("run", "alive", 2.4), 3);
  assert.equal(pointsOf("run", "alive", 1.5), -1);
  assert.equal(pointsOf("run", "dead", null), -1);
  assert.equal(pointsOf("run", "alive", null), null);
  assert.equal(pointsOf("watch", "dead", null), null);
  assert.equal(pointsOf("suspicious", "unknown", null), null);
});

test("price reference: DexScreener's price, or the curve cap over a billion tokens", () => {
  assert.equal(priceRefOf({ market: { priceUsd: 0.002 } } as never, 100), 0.002);
  assert.equal(priceRefOf({ market: null, chain: { graduated: false, quote: null, curveSol: 0 } } as never, 100), ((30 ** 2 / 32.19) * 100) / 1e9);
  assert.equal(priceRefOf({ market: null, chain: null } as never, 100), null);
});

test("the exam's last seats go to the launches nearest the odds model's line, not to sure deaths", () => {
  const tok = (mint: string, run: number, liq = 0) => ({ mint, complete: false, market: { liquidityUsd: liq }, chain: { odds: { run } } });
  const sturdy = [1, 2, 3].map((i) => tok(`S${i}`, 0.01, 50_000));
  const lively = [1, 2, 3].map((i) => tok(`L${i}`, 0.5));
  const dying = Array.from({ length: 20 }, (_, i) => tok(`D${String(i).padStart(2, "0")}`, 0.001));
  const close = [tok("C1", 0.09), tok("C2", 0.06)];
  const exam = drawExam([...sturdy, ...lively, ...dying, ...close], 8, "2026-12-08");
  assert.equal(exam.length, 8);
  assert.deepEqual(exam.slice(6).map((t) => t.mint).sort(), ["C1", "C2"]);
});

test("a 2x answer is graded on the next day's price over the exam's, and placing goes by points", async () => {
  const state = new Map<string, unknown>();
  const store = { get: async (k: string) => state.get(k) ?? null, set: async (k: string, v: unknown) => void state.set(k, v) };
  const now = Date.parse("2026-12-08T12:00:00Z");
  const night = nightOf(now, "07:00");
  state.set(CONTEST.exam(night), { night, tokens: [{ mint: "R", priceUsd: 0.001 }, { mint: "F", priceUsd: 0.001 }] });
  assert.ok((await submitAnswers(store as never, "RUNNER", [{ mint: "R", verdict: "run" }, { mint: "F", verdict: "run" }], "07:00", now)).ok);
  assert.ok((await submitAnswers(store as never, "SAFE", [{ mint: "R", verdict: "promising" }, { mint: "F", verdict: "promising" }], "07:00", now)).ok);
  const obs = (mint: string, price: number) => ({ mint, symbol: mint, source: "followup", market: { priceUsd: price, liquidityUsd: 50_000, priceChange24h: 0 }, seenAt: now }) as never;
  await regrade(store as never, night, [obs("R", 0.0025), obs("F", 0.0012)], { balance: async () => 2_000_000, watch: false });
  const f = state.get(`followup:${night}`) as Record<string, { x: number }>;
  assert.equal(f.R!.x, 2.5);
  assert.equal(f.F!.x, 1.2);
  const view = await humansView(store as never, "07:00", null, now);
  const pts = Object.fromEntries(view.standings.map((s) => [s.id.slice(0, 4), s.points]));
  // RUNNER: +3 for R, -1 for F; SAFE: +1 and +1.
  assert.deepEqual(pts, { "RUNN": 2, "SAFE": 2 });
  assert.equal(view.rules.holdMin, 1_000_000);
});
