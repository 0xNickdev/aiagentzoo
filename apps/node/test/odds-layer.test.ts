import assert from "node:assert/strict";
import { test } from "node:test";
import { layered } from "../src/chain/odds.ts";

test("odds: the volume layer raises odds with minute-five volume, leaves small launches to the raw odds' order", () => {
  // More SOL traded by minute five, higher odds on every line.
  for (let k = 0; k < 4; k++) {
    const lo = layered(0.05, k, 10, 50);
    const hi = layered(0.05, k, 300, 50);
    assert.ok(hi > lo, `line ${k}: ${hi} > ${lo}`);
  }
  // Higher raw odds stay higher at the same volume.
  assert.ok(layered(0.3, 1, 100, 50) > layered(0.03, 1, 100, 50));
  // A launch under ten buyers is read without volume, as the lab saw it.
  assert.equal(layered(0.05, 1, 5, 3), layered(0.05, 1, 500, 3));
  // Bounded.
  const p = layered(0.99, 0, 1e6, 500);
  assert.ok(p > 0 && p < 1);
});
