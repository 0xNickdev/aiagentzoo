import assert from "node:assert/strict";
import { test } from "node:test";
import { routeOf, StallWatch, track } from "../src/stalls.ts";

test("stalls: a late tick is a stall naming the requests open then, kept ten minutes for /health", () => {
  const logs: string[] = [];
  const w = new StallWatch((m) => logs.push(m));
  const t0 = Date.now();
  assert.equal(w.tick(t0), null);
  const done = w.begin("GET", "/v1/lab/screen");
  w.begin("GET", "/v1/check/23S38aZFAhVazrFmKmd1mZMyoDG4h6oAKm8HMcaZpump");
  assert.equal(w.tick(t0 + 400), null); // 300 ms late: under the line
  const s = w.tick(t0 + 400 + 100 + 2_000);
  assert.ok(s);
  assert.equal(s.ms, 2_000);
  assert.deepEqual(s.open, ["GET /v1/lab/screen", "GET /v1/check/:id"]);
  assert.match(logs[0]!, /held 2000 ms; open: GET \/v1\/lab\/screen/);
  done();
  assert.deepEqual(w.summary(t0 + 3_000), { count: 1, worstMs: 2_000, worstOpen: ["GET /v1/lab/screen", "GET /v1/check/:id"], worstAt: t0 + 2_500 });
  assert.equal(w.summary(t0 + 11 * 60_000).count, 0);
});

test("stalls: route names fold addresses and keep the path", () => {
  assert.equal(routeOf("GET", "/v1/chain/odds/7bPmJ6rozupE2dUaTYeRAaRfwSTRVeqXmjirS4tCpump"), "GET /v1/chain/odds/:id");
  assert.equal(routeOf("POST", "/v1/radar/webhooks"), "POST /v1/radar/webhooks");
});

test("stalls: background work run under track() is named when no request was open", () => {
  const logs: string[] = [];
  const w = new StallWatch((m) => logs.push(m));
  const t0 = Date.now();
  w.tick(t0);
  const end = Date.now() + 150;
  track("feed build", () => {
    while (Date.now() < end);
  });
  const s = w.tick(Date.now() + 1_000);
  assert.ok(s);
  assert.match(s.open[0]!, /^feed build \d+ ms$/);
});
