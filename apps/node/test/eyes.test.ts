import assert from "node:assert/strict";
import { test } from "node:test";
import { Eyes, EYES_WINDOW_MS } from "../src/eyes.ts";

test("eyes: distinct viewers in the last hour, a repeat look counts once", () => {
  const e = new Eyes();
  const t = 1_000_000;
  e.see("A", "ip|1", t);
  e.see("A", "ip|1", t + 5_000);
  e.see("A", "tg|2", t + 10_000);
  e.see("B", "ip|1", t);
  assert.equal(e.count("A", t + 20_000), 2);
  assert.equal(e.count("B", t + 20_000), 1);
  assert.equal(e.count("C", t), 0);
});

test("eyes: a look older than an hour drops out", () => {
  const e = new Eyes();
  e.see("A", "ip|1", 0);
  e.see("A", "ip|2", EYES_WINDOW_MS / 2);
  assert.equal(e.count("A", EYES_WINDOW_MS + 1), 1);
  assert.equal(e.count("A", 2 * EYES_WINDOW_MS), 0);
});

test("eyes: a viewer who opened more than 60 coins in the hour is a scanner and counts nowhere", () => {
  const e = new Eyes();
  for (let i = 0; i < 70; i++) e.see(`M${i}`, "ip|bot", 1_000 + i);
  e.see("M0", "ip|person", 2_000);
  assert.equal(e.count("M0", 3_000), 1);
  assert.equal(e.count("M69", 3_000), 0);
  assert.deepEqual(e.top(5, 3_000), []);
});

test("eyes: top lists coins with two or more viewers, most first", () => {
  const e = new Eyes();
  for (const v of ["a", "b", "c"]) e.see("X", v, 10);
  for (const v of ["a", "b"]) e.see("Y", v, 10);
  e.see("Z", "a", 10);
  assert.deepEqual(e.top(5, 20), [{ mint: "X", eyes: 3 }, { mint: "Y", eyes: 2 }]);
});
