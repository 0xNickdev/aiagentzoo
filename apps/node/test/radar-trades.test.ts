import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { ensureTrades, pruneTrades, staircaseOf, TradeRing, type TradeRow, TRADES_KEEP_MS, writeTrades } from "../src/chain/radar-trades.ts";
import { organicOf } from "../src/chain/organic.ts";

// A seeded random so the streams are the same every run.
function rng(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

/** Five bot wallets buying 0.5 SOL every ~3 s, each lifting the price 0.1%: a staircase. */
function staircase(): TradeRow[] {
  const out: TradeRow[] = [];
  let p = 1e-7;
  for (let ms = 5 * 60_000; ms < 20 * 60_000; ms += 3_000) {
    p *= 1.001;
    out.push({ ms, wallet: `bot${(ms / 3_000) % 5}`, buy: true, sol: 0.5, tokens: 0.5 / p, price: p });
  }
  return out;
}

/** Many wallets, random sizes and timing, buys and sells: the price wanders. */
function organic(): TradeRow[] {
  const r = rng(7);
  const out: TradeRow[] = [];
  let p = 1e-7;
  let ms = 5 * 60_000;
  while (ms < 20 * 60_000) {
    ms += Math.floor(r() * 8_000);
    const buy = r() < 0.6;
    const sol = 0.05 + r() * r() * 5;
    p *= buy ? 1 + sol * 0.01 : 1 - sol * 0.012;
    out.push({ ms, wallet: `w${Math.floor(r() * 400)}`, buy, sol, tokens: sol / p, price: p });
  }
  return out;
}

test("a staircase fires: many small up windows, low variance, few wallets", () => {
  const s = staircaseOf(staircase())!;
  assert.equal(s.windows, 30);
  assert.ok(s.up >= 29, `up ${s.up}`);
  assert.equal(s.top10Buys, 1);
  assert.equal(s.sizeTop3, 1);
  assert.equal(s.sizeCv, 0);
  assert.equal(s.gapCv, 0);
  assert.equal(s.buyers, 5);
  assert.equal(s.maxDd, 0);
  assert.ok(s.fired);
});

test("an organic stream does not fire", () => {
  const s = staircaseOf(organic())!;
  assert.ok(!s.fired);
  assert.ok(s.up < 20, `up ${s.up}`);
  assert.ok(s.top10Buys < 0.6, `top10 ${s.top10Buys}`);
  assert.ok(s.maxDd > 0.05);
  assert.ok(s.gapCv > 0.3);
});

test("too few trades say nothing; trades outside minute 5-20 are left out", () => {
  assert.equal(staircaseOf(staircase().slice(0, 20)), null);
  const early = staircase().map((t) => ({ ...t, ms: t.ms - 15 * 60_000 - 1 }));
  assert.equal(staircaseOf(early), null);
});

test("the staircase line tags the coin botted", () => {
  const stairs = staircaseOf(staircase())!;
  const o = organicOf({ buyers: 5, buys: 300, sells: 0, solIn: 150, stairs })!;
  assert.equal(o.tag, "botted");
  assert.match(o.lines[0]!, /^price climbed in \d+ near-identical steps from a few wallets$/);
  const plain = organicOf({ buyers: 5, buys: 300, sells: 0, solIn: 150, stairs: staircaseOf(organic()) })!;
  assert.notEqual(plain.tag, "botted");
});

test("the ring keeps the newest trades in order once full", () => {
  const r = new TradeRing(3);
  for (let i = 0; i < 5; i++) r.push(i, `w${i}`, i % 2 === 0, i, i, i);
  assert.deepEqual(r.rows().map((t) => t.ms), [2, 3, 4]);
  assert.equal(r.size, 3);
});

test("trades write in one transaction and prune past 14 days", () => {
  const db = new DatabaseSync(":memory:");
  ensureTrades(db);
  const now = Date.now();
  assert.equal(writeTrades(db, "old", now - TRADES_KEEP_MS - 1, staircase()), 300);
  writeTrades(db, "new", now, organic().slice(0, 50));
  assert.equal(pruneTrades(db, now, 100), 300);
  const left = db.prepare("SELECT COUNT(*) n, SUM(side) b FROM radar_trades").get() as { n: number; b: number };
  assert.equal(left.n, 50);
});
