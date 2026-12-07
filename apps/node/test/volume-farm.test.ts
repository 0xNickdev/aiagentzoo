import assert from "node:assert/strict";
import { test } from "node:test";
import { PumpTape } from "../src/chain/pump.ts";

const MINT = "VoLumeFarm111111111111111111111111111pump";
const DEV = "Dev1111111111111111111111111111111111111111";
const W = (i: number) => `W${String(i).padStart(3, "0")}111111111111111111111111111111111111`;

test("volume farm: a day of trades kept once watched; wallets buying and selling back half the SOL is a farm, a crowd of buyers is not", () => {
  const t0 = Date.now() - 3_600_000;
  const make = () => {
    const tape = new PumpTape();
    tape.apply({ kind: "create", name: "f", symbol: "F", mint: MINT, creator: DEV, ts: t0 }, t0);
    return tape;
  };
  // Not watched: nothing kept.
  const quiet = make();
  for (let i = 0; i < 100; i++) quiet.apply({ kind: "trade", mint: MINT, user: W(i % 6), isBuy: i % 2 === 0, sol: 0.5, tokens: 1e7, ts: t0 + 1_000 + i * 1_000, curveSol: 10 }, t0 + 1_000 + i * 1_000);
  assert.equal(quiet.recentVolumeOf(MINT), null);

  // Six wallets trading back and forth, plus a few one-way buyers: a farm.
  const farm = make();
  farm.watchRecent(MINT, t0);
  for (let i = 0; i < 120; i++) farm.apply({ kind: "trade", mint: MINT, user: W(i % 6), isBuy: Math.floor(i / 6) % 2 === 0, sol: 0.5, tokens: 1e7, ts: t0 + 1_000 + i * 1_000, curveSol: 10 }, t0 + 1_000 + i * 1_000);
  for (let i = 0; i < 10; i++) farm.apply({ kind: "trade", mint: MINT, user: W(100 + i), isBuy: true, sol: 0.5, tokens: 1e7, ts: t0 + 200_000 + i * 1_000, curveSol: 10 }, t0 + 200_000 + i * 1_000);
  const v = farm.recentVolumeOf(MINT, t0 + 300_000)!;
  assert.ok(v);
  assert.equal(v.trades, 130);
  assert.equal(v.roundTripWallets, 6);
  assert.ok(v.roundTripShare > 0.9 && v.farm);
  assert.equal(v.wallets, 16);

  // A hundred wallets that each buy once: busy, not a farm.
  const crowd = make();
  crowd.watchRecent(MINT, t0);
  for (let i = 0; i < 100; i++) crowd.apply({ kind: "trade", mint: MINT, user: W(i), isBuy: true, sol: 0.5, tokens: 1e7, ts: t0 + 1_000 + i * 1_000, curveSol: 10 }, t0 + 1_000 + i * 1_000);
  const c = crowd.recentVolumeOf(MINT, t0 + 300_000)!;
  assert.equal(c.farm, false);
  assert.equal(c.roundTripWallets, 0);

  // Too little to say, and a day later the window is empty.
  const few = make();
  few.watchRecent(MINT, t0);
  for (let i = 0; i < 20; i++) few.apply({ kind: "trade", mint: MINT, user: W(i % 2), isBuy: i % 2 === 0, sol: 1, tokens: 1e7, ts: t0 + 1_000 + i, curveSol: 10 }, t0 + 1_000 + i);
  assert.equal(few.recentVolumeOf(MINT), null);
  assert.equal(farm.recentVolumeOf(MINT, t0 + 26 * 3_600_000), null);
});
