import { test } from "node:test";
import assert from "node:assert/strict";
import { boards } from "../src/chain/feed.ts";

test("feed boards: a coin on one board only, a launch series once per board with how many more", () => {
  const creator: Record<string, string> = { y1: "W", y2: "W", y3: "W", a: "A", one: "O", bad: "W" };
  const row = (m: string) => (m === "bad" ? null : { mint: m });
  const b = boards({ fresh: ["y1", "y2", "one", "bad", "y3", "a"], soon: ["one"], migrated: [] }, row, (m) => creator[m]);
  assert.deepEqual(b.new, [{ mint: "y1", more: 3 }, { mint: "a" }], "y2, bad and y3 fold into y1");
  assert.deepEqual(b.soon, [{ mint: "one" }], "a coin past a third of the curve is on soon only");
  const m = boards({ fresh: [], soon: ["g"], migrated: ["g"] }, row, () => undefined);
  assert.deepEqual([m.soon, m.migrated], [[], [{ mint: "g" }]]);
});
