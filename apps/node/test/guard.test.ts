import { test } from "node:test";
import assert from "node:assert/strict";
import { type GuardState, guardStep } from "../src/chain/guard.ts";

const base: GuardState = {
  mint: "M", symbol: "X", at: 0, ageMin: 10, graduated: false, devSold: 0, bundlersHeld: 0.2, bundlersPeak: 0.2,
  earlyShare: 0.15, earlyHeld: 0.15, crewHeld: 0.04, curveSol: 40, poolSol: null, poolPeak: null, drained: false,
};

test("the first look only sets the memo", () => {
  const r = guardStep(undefined, { ...base, devSold: 0.8 });
  assert.equal(r.alerts.length, 0);
  assert.equal(r.memo.steps.dev, 2);
});

test("each step fires once, and a dev who sells in three goes is three alerts", () => {
  let { memo } = guardStep(undefined, base);
  const seen: string[] = [];
  for (const d of [0.1, 0.1, 0.6, 0.6, 1]) {
    const r = guardStep(memo, { ...base, devSold: d });
    memo = r.memo;
    seen.push(...r.alerts.map((a) => `${a.kind}${a.level}`));
  }
  assert.deepEqual(seen, ["dev1", "dev2", "dev3"]);
});

test("bundlers, early wallets, crew and the curve", () => {
  const { memo } = guardStep(undefined, base);
  const r = guardStep(memo, { ...base, bundlersHeld: 0.09, earlyHeld: 0.01, crewHeld: 0.01, curveSol: 15 });
  assert.deepEqual(r.alerts.map((a) => `${a.kind}${a.level}`), ["bundlers2", "early3", "crew2", "curve3"]);
  assert.match(r.alerts[0]!.text, /bundlers sold 55% of their bag: they held 20% of the supply, now 9%/);
});

test("small groups are not worth an alert", () => {
  const small = { ...base, bundlersPeak: 0.02, bundlersHeld: 0.02, earlyShare: 0.02, earlyHeld: 0.02, crewHeld: 0.005, curveSol: 5 };
  const { memo } = guardStep(undefined, small);
  const r = guardStep(memo, { ...small, bundlersHeld: 0, earlyHeld: 0, crewHeld: 0, curveSol: 1 });
  assert.equal(r.alerts.length, 0);
});

test("a drained pool says so, and a later partial refill does not ring again", () => {
  const g = { ...base, graduated: true, curveSol: null, poolSol: 80, poolPeak: 85 };
  let { memo } = guardStep(undefined, g);
  const r = guardStep(memo, { ...g, poolSol: 5, drained: true });
  assert.equal(r.alerts.length, 1);
  assert.match(r.alerts[0]!.text, /pool is drained: 85.0 → 5.0 SOL/);
  memo = r.memo;
  assert.equal(guardStep(memo, { ...g, poolSol: 40, drained: true }).alerts.length, 0);
});
