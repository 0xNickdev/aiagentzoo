import assert from "node:assert/strict";
import { test } from "node:test";
import { feedBody } from "../src/chain/feed.ts";
import { tape } from "../src/chain/pump.ts";

/** A dev who dumped 18 of 18 since October but launched once in two days: the feed reads the long memory, as the x-ray does. */
test("the feed leaves out a new coin whose creator's long record is a serial dump", () => {
  const now = Date.now();
  const dev = "Dev1111111111111111111111111111111111111111";
  const mint = "Feed111111111111111111111111111111111111pump";
  tape.apply({ kind: "create", mint, creator: dev, name: "cheap", symbol: "cheap", ts: now - 30_000 } as never, now);
  const ids = () => JSON.stringify(feedBody(now, (rec, w) => w === dev ? { ...(rec ?? { wallet: dev, launches24h: 1, recent: [] }), launches48h: 18, dumped: 18, medianDumpMin: 4, graduated: 0 } as never : rec));
  const plain = JSON.stringify(feedBody(now));
  // Without the memory the coin may show; with it, never.
  assert.ok(!ids().includes(mint));
  assert.ok(plain.includes(mint), "the coin shows without the memory, so the test means something");
});
