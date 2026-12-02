import assert from "node:assert/strict";
import { test } from "node:test";
import { binOf, GRADE_AFTER_MS, OddsRecord } from "../src/chain/odds-record.ts";

test("odds record: calls graded a day later per rung, peaks before minute five not counted", () => {
  const r = new OddsRecord(null);
  const t0 = 1_000_000;
  r.log("a", t0, [0.3, 0.1, 0.04, 0.01]);
  r.log("b", t0, [0.3, 0.1, 0.04, 0.01]);
  r.log("c", t0, [0.3, 0.1, 0.04, 0.01]);
  const peaks: Record<string, { peak: number; at: number }> = { a: { peak: 800, at: t0 + 60_000 }, b: { peak: 900, at: t0 - 1 } };
  assert.equal(r.grade(t0 + 1000, (m) => peaks[m] ?? null), 0);
  assert.equal(r.grade(t0 + GRADE_AFTER_MS, (m) => peaks[m] ?? null), 2); // c dropped: no longer on the tape
  const s = r.summary();
  const bin = (rung: number, p: number) => s.rungs[rung]!.bins[binOf(p)]!;
  assert.deepEqual([bin(0, 0.3).n, bin(0, 0.3).actual], [2, 0.5]); // a ran past 85, b's peak came before minute five
  assert.equal(bin(2, 0.04).actual, 0.5); // a passed 700
  assert.equal(bin(3, 0.01).actual, 0); // nobody passed 1400
});
