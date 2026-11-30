import assert from "node:assert/strict";
import { test } from "node:test";
import { tape } from "../src/chain/pump.ts";

test("live watchers and bars API exist on the tape", () => {
  assert.equal(tape.barsOf("nope"), null);
  const off = tape.watchLive("x", () => {});
  assert.equal(tape.liveWatchers() >= 1, true);
  off();
});
