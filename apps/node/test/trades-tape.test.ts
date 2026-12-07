import assert from "node:assert/strict";
import { test } from "node:test";
import { PumpTape, TRADES_IDLE_MS, TRADES_KEEP } from "../src/chain/pump.ts";

const MINT = "Tr4desTape1111111111111111111111111111pump";
const DEV = "Dev1111111111111111111111111111111111111111";
const W = (i: number) => `W${String(i).padStart(3, "0")}111111111111111111111111111111111111`;

test("the trades tape keeps a coin's last trades newest first, tags the dev, and streams each trade live", () => {
  const tape = new PumpTape();
  const t0 = Date.now() - 60_000;
  tape.apply({ kind: "create", name: "t", symbol: "T", mint: MINT, creator: DEV, ts: t0 }, t0);
  assert.deepEqual(tape.tradesOf(MINT), []);
  assert.equal(tape.tradesOf("nope"), null);

  const seen: Array<{ wallet: string; buy: boolean }> = [];
  const off = tape.watchLive(MINT, (p) => seen.push({ wallet: p.trade.wallet, buy: p.trade.buy }));
  tape.apply({ kind: "trade", mint: MINT, user: DEV, isBuy: true, sol: 1, tokens: 3e7, ts: t0 + 100, curveSol: 1 }, t0 + 100);
  for (let i = 0; i < TRADES_KEEP + 5; i++) {
    const ts = t0 + 1_000 + i * 100;
    tape.apply({ kind: "trade", mint: MINT, user: W(i), isBuy: i % 3 !== 0, sol: 0.2, tokens: 5e6, ts, curveSol: 2 }, ts);
  }
  off();

  const list = tape.tradesOf(MINT)!;
  assert.equal(list.length, TRADES_KEEP, "only the last trades are kept");
  assert.equal(list[0]!.wallet, W(TRADES_KEEP + 4), "newest first");
  assert.ok(list.every((x, i) => i === 0 || list[i - 1]!.ts >= x.ts));
  assert.ok(list.every((x) => x.cap > 0 && x.sol === 0.2));
  assert.equal(list[0]!.buy, (TRADES_KEEP + 4) % 3 !== 0);
  assert.equal(seen.length, TRADES_KEEP + 6, "every priced trade went to the live page");
  assert.deepEqual(seen[0], { wallet: DEV, buy: true });

  // The dev's own trade carries the dev tag while it is still on the tape.
  const t2 = new PumpTape();
  t2.apply({ kind: "create", name: "t", symbol: "T", mint: MINT, creator: DEV, ts: t0 }, t0);
  t2.apply({ kind: "trade", mint: MINT, user: DEV, isBuy: false, sol: 0.5, tokens: 1e7, ts: t0 + 500, curveSol: 1 }, t0 + 500);
  assert.deepEqual(t2.tradesOf(MINT)![0]!.tags.includes("dev"), true);
  // Half an hour quiet: nothing to show.
  assert.deepEqual(t2.tradesOf(MINT, t0 + 500 + TRADES_IDLE_MS + 1), []);
});
