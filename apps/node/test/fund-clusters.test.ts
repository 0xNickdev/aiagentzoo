import assert from "node:assert/strict";
import { test } from "node:test";
import { fundClusterLine, fundClusterOf } from "../src/chain/fund-clusters.ts";

const chains: Record<string, string[]> = {
  b1: ["m1", "HUB"], b2: ["m2", "HUB"], b3: ["m3", "HUB"], b4: ["m4", "HUB"], // one hand two hops back
  b5: ["x5"], b6: ["x6"], b7: ["b5"], // b5 paid b7 directly
  dev: ["d1"], b8: ["d1"], b9: ["dev"], // paid from the dev's side
};
for (let i = 10; i < 30; i++) chains[`b${i}`] = [`own${i}`];
const of = (w: string) => chains[w] ?? [];
const buyers = Object.keys(chains).filter((k) => k !== "dev");

test("buyers meeting two hops back are one group", () => {
  const f = fundClusterOf(buyers, of, "dev");
  assert.equal(f.of, 29);
  assert.equal(f.largest, 4);
  assert.equal(f.largestHop, 2);
  assert.equal(f.groups, 2); // HUB four and b5+b7; b8 and b9 meet only through the dev
  assert.equal(f.devLinked, 2);
});

test("a line only when the group is big enough", () => {
  const f = fundClusterOf(buyers, of, "dev");
  assert.match(fundClusterLine(f) ?? "", /2 were paid from the dev's side/);
  assert.equal(fundClusterLine({ ...f, traced: 5 }), null);
  assert.match(fundClusterLine({ ...f, largest: 8 }) ?? "", /8 of the first 29 buyers were paid from one wallet 2 hops back/);
});

test("side wallets: chains stop at a hub", async () => {
  const { SideWallets } = await import("../src/chain/sidewallets.ts");
  const s = new SideWallets({ kol: () => null } as never);
  const funders: Array<[string, { funder: string | null; at: number }]> = [["a", { funder: "f", at: Date.now() }], ["f", { funder: "g", at: Date.now() }], ["g", { funder: "a", at: Date.now() }]];
  for (let i = 0; i < 60; i++) funders.push([`k${i}`, { funder: "hub", at: Date.now() }]);
  funders.push(["h", { funder: "hub", at: Date.now() }]);
  s.load(JSON.stringify({ v: 1, funders }));
  assert.deepEqual(s.chainOf("a"), ["f", "g"]); // loop back to a cut
  assert.deepEqual(s.chainOf("h"), []);
});

test("farm stop: half the first buyers from one wallet", async () => {
  const { farmed } = await import("../src/chain/radar.ts");
  const base = { of: 30, traced: 21, largestHop: 2, groups: 1, clustered: 16, devLinked: 0 };
  assert.equal(farmed({ ...base, largest: 16 }), true); // $NVIDIA, 30 Nov
  assert.equal(farmed({ ...base, largest: 14 }), false);
  assert.equal(farmed({ ...base, largest: 16, traced: 8 }), false);
});

test("bot message: warnings shown first and never cut", async () => {
  const { organicShown } = await import("../src/telegram.ts");
  const lines = ["net +85 SOL still flowing in", "sells caught up with buys after minute 5", "20 of the first 30 buyers still hold", "bump bot activity: 16 tiny buy-sell pairs from 16 wallets", "16 of the first 30 buyers were paid from one wallet 2 hops back"];
  const shown = organicShown(lines);
  assert.equal(shown.length, 5);
  assert.match(shown[0]!, /bump bot/);
  assert.match(shown[1]!, /paid from one wallet/);
});
