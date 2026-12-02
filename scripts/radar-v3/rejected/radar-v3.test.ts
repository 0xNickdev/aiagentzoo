import assert from "node:assert/strict";
import { test } from "node:test";
import { v3Score, v3SelfCheck } from "../src/chain/radar-v3.ts";

test("radar v3: the TypeScript trees give the fit's own scores, and a dead launch scores below a busy one", () => {
  assert.ok(v3SelfCheck() < 1e-6, `largest difference ${v3SelfCheck()}`);
  const t = Date.UTC(2026, 11, 2, 14);
  const dead = v3Score({ createdAt: t, buyers: 12, buys: 30, sells: 40, curveSol: 0.01, creatorSoldPct: 100, top5BuyingPct: 90, earlyHeldPct: 0, churnPct: 70, score: 80, verdict: "avoid", solIn: 2 })!;
  const busy = v3Score({ createdAt: t, buyers: 180, buys: 320, sells: 90, curveSol: 45, creatorSoldPct: 0, top5BuyingPct: 25, earlyHeldPct: 40, churnPct: 15, score: 40, verdict: "caution", solIn: 90 })!;
  assert.ok(busy.p > dead.p, `${busy.p} > ${dead.p}`);
  assert.equal(v3Score({ createdAt: t, graduated: true }), null);
});
