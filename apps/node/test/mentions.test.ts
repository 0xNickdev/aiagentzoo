import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { Mentions } from "../src/chain/mentions.ts";

test("a sighting keeps only what the link proves: the handle in it, the time in the post id, 50 per coin", () => {
  const m = new Mentions(new DatabaseSync(":memory:"));
  const mint = "So11111111111111111111111111111111111111112";
  // id 1796000000000000000 >> 22 + epoch = the post's real millisecond
  const id = 1796000000000000000n;
  const at = Number((id >> 22n) + 1288834974657n);
  const url = `https://x.com/somekol/status/${id}`;
  assert.equal(m.note({ mint, handle: "otherkol", url, postAt: at }), false, "handle not in the link");
  assert.equal(m.note({ mint, handle: "somekol", url, postAt: 1 }, at + 1000), true);
  assert.equal(m.of(mint)[0]!.postAt, at, "the claimed time is ignored");
  for (let i = 0; i < 60; i++) m.note({ mint, handle: "a", url: `https://x.com/a/status/${id + BigInt(i + 1)}`, postAt: at }, at + 1000);
  assert.equal(m.of(mint, 100).length, 50);
});
