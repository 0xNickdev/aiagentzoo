import { test } from "node:test";
import assert from "node:assert/strict";
import { oddsOf, type OddsInputs } from "../src/chain/odds.ts";
import { oddsAbove, sectionOf } from "../src/chain/live-odds.ts";
import { artificialVolumeOf } from "../src/chain/check.ts";
import type { ChainFacts } from "../src/chain/pump.ts";
import { signalPayload } from "../src/webhooks.ts";

const inputs: OddsInputs = { still5: true, dumped5: false, devSold5: false, priorLaunches: 0, priorDumped: 0, priorGraduated: 0, launchShare: 0.02, devShare: 0.04, buyers1m: 30, buyers5: 120, insiders: false, wash: 0, crew2: false, ring3: false, social: true, mayhem: false, funderExchange: false, funderMany: false };

test("odds above the cap: lines it passed are left out, the curve's read replaces minute five's where there is one", () => {
  const odds = oddsOf(inputs, "5min");
  // At 50 SOL every line is above it, each from minute five.
  const all = oddsAbove(odds, 50, 100);
  assert.deepEqual(all.map((l) => l.capSol), [85, 300, 700, 1400]);
  assert.ok(all.every((l) => l.read === "minute5"));
  assert.equal(all[0]!.p, odds.run);
  assert.equal(all[1]!.capUsd, 30_000);
  // At 320 SOL the 85 and 300 lines are behind it.
  assert.deepEqual(oddsAbove(odds, 320, null).map((l) => [l.capSol, l.capUsd]), [[700, null], [1400, null]]);
  // From the curve (minute 15): a passed line goes, the others read "now".
  odds.fromHere = { minute: 15, fit: "t", lines: [{ capSol: 85, p: 1, passed: true }, { capSol: 300, p: 0.2, passed: false }, { capSol: 700, p: 0.1, passed: false }, { capSol: 1400, p: 0.05, passed: false }] };
  const here = oddsAbove(odds, 90, 100);
  assert.deepEqual(here.map((l) => [l.capSol, l.p, l.read]), [[300, 0.2, "now"], [700, 0.1, "now"], [1400, 0.05, "now"]]);
});

test("the feed board a coin sits on", () => {
  assert.equal(sectionOf({ graduated: false, curveSol: 5 }), "new");
  assert.equal(sectionOf({ graduated: false, curveSol: null }), "new");
  assert.equal(sectionOf({ graduated: false, curveSol: 30 }), "soon");
  assert.equal(sectionOf({ graduated: true, curveSol: 85 }), "migrated");
});

test("artificial volume: churn from 30% or three bump bots, never on mayhem or an established coin", () => {
  const f = { washShare: 0.42, bumps: 0, mayhem: false, graduated: false, drained: false, quote: null, ageMin: 30, poolSol: null } as unknown as ChainFacts;
  assert.deepEqual(artificialVolumeOf(f), { pct: 42, bumps: 0 });
  assert.equal(artificialVolumeOf({ ...f, washShare: 0.2 }), null);
  assert.deepEqual(artificialVolumeOf({ ...f, washShare: 0.2, bumps: 4 }), { pct: null, bumps: 4 });
  assert.equal(artificialVolumeOf({ ...f, mayhem: true }), null);
  // Weeks old with a deep pool: churn is how its market trades, not a launch being faked.
  assert.equal(artificialVolumeOf({ ...f, graduated: true, ageMin: 60 * 24 * 30, poolSol: 500 }), null);
});

test("a webhook carries the x-ray's lines beside the signal, and still goes out without them", () => {
  const s = { mint: "M", symbol: "S", capAtSignal: 150, tier: "strong", reasons: ["r"] };
  const bare = signalPayload(s, 100);
  assert.equal(bare.capUsd, 15_000);
  assert.equal("verdict" in bare, false);
  const full = signalPayload(s, 100, { section: "new", verdict: "caution", odds: { run: 0.1 } }) as Record<string, unknown>;
  assert.equal(full.section, "new");
  assert.equal(full.verdict, "caution");
  assert.equal(full.mint, "M", "the card never overwrites the signal's own fields");
  assert.equal(Object.keys(full).at(-1), "note");
});
