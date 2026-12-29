import { test } from "node:test";
import assert from "node:assert/strict";
import { makeGuard } from "../src/guard-bot.ts";
import type { GuardState } from "../src/chain/guard.ts";

const W = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
const M = "So11111111111111111111111111111111111111112";

test("guard: first round sets the baseline, a dev sell after that is one message", async () => {
  const kv = new Map<string, unknown>();
  const store = { get: async (k: string) => kv.get(k), set: async (k: string, v: unknown) => void kv.set(k, v), delete: async (k: string) => void kv.delete(k) } as never;
  let state: GuardState = { mint: M, symbol: "TEST", at: 0, ageMin: 3, graduated: false, devSold: 0, bundlersHeld: 0.1, bundlersPeak: 0.1, earlyShare: null, earlyHeld: null, crewHeld: null, curveSol: 30, poolSol: null, poolPeak: null, drained: false };
  const sent: string[] = [];
  const g = makeGuard({
    store,
    log: () => {},
    send: async (_c, text) => void sent.push(text),
    north: async <T,>(path: string) => (path.includes("/wallet/") ? { followed: [{ mint: M, symbol: "TEST", amount: 1 }], other: 0 } : { coins: [state] }) as T,
  });
  await g.command(1, W, W);
  assert.match(sent[0]!, /Guarding 1 coin/);
  assert.equal(await g.tick(1e6), 0);
  state = { ...state, devSold: 0.95, bundlersHeld: 0.01 };
  assert.equal(await g.tick(2e6), 1);
  assert.match(sent[1]!, /🔴 <b>\$TEST<\/b> · in your wallet\nthe dev is out: sold 95%\nbundlers sold 90%/);
  assert.equal(await g.tick(3e6), 0);
  await g.command(1, "off", undefined);
  assert.equal(await g.tick(4e6), 0);
});
