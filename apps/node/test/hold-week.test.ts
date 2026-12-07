import { test } from "node:test";
import assert from "node:assert/strict";
import { ataOf, HOLD_WATCH, minBalanceBetween, TOKEN_MINT, watchHolding } from "../src/holders.ts";


test("the classic associated token account is derived like the chain does", () => {
  // A known pair: wallet So11...12 is not used, so check shape and determinism.
  const [a, b] = ataOf("11111111111111111111111111111111");
  assert.ok(a && b && a !== b && a.length >= 32);
  assert.deepEqual(ataOf("11111111111111111111111111111111"), [a, b]);
});

test("the lowest balance in the window is read from each transaction's before and after", async () => {
  const [ata] = ataOf("11111111111111111111111111111111");
  const t0 = 1_800_000_000_000;
  const tx = (slot: number, pre: number, post: number) => ({ slot, blockTime: slot, meta: { err: null, preTokenBalances: [{ accountIndex: 1, mint: TOKEN_MINT, uiTokenAmount: { uiAmount: pre } }], postTokenBalances: [{ accountIndex: 1, mint: TOKEN_MINT, uiTokenAmount: { uiAmount: post } }] }, transaction: { message: { accountKeys: ["payer", ata] } } });
  // Held 600k, sold down to 100k, bought back to 700k; one older sale before the window does not count.
  const txs: Record<string, ReturnType<typeof tx>> = { s3: tx(t0 / 1000 + 300, 100_000, 700_000), s2: tx(t0 / 1000 + 200, 600_000, 100_000), s1: tx(t0 / 1000 - 100, 900_000, 600_000) };
  const rpc = async (m: string, p: unknown[]): Promise<any> => {
    if (m === "getTokenAccountsByOwner") return { value: [{ pubkey: ata, account: { data: { parsed: { info: { tokenAmount: { uiAmount: 700_000 } } } } } }] };
    if (m === "getSignaturesForAddress") return p[0] === ata ? ["s3", "s2", "s1"].map((signature) => ({ signature, blockTime: txs[signature]!.blockTime, err: null })) : [];
    if (m === "getTransaction") return txs[p[0] as string];
    return null;
  };
  assert.equal(await minBalanceBetween("11111111111111111111111111111111", t0, t0 + 1_000_000, rpc), 100_000);
  // Before the sale: never under.
  assert.equal(await minBalanceBetween("11111111111111111111111111111111", t0, t0 + 150_000, rpc), 600_000);
  // No change in the window: the balance now.
  assert.equal(await minBalanceBetween("11111111111111111111111111111111", t0 + 400_000, t0 + 500_000, rpc), 700_000);
  // A failed read puts nobody out.
  assert.equal(await minBalanceBetween("11111111111111111111111111111111", t0, t0 + 1, async () => null), null);
  assert.equal(await minBalanceBetween("not a wallet", t0, t0 + 1, rpc), null);
});

test("a player who traded the bag under the minimum after the first answer is out of the week's standings", async () => {
  const state = new Map<string, unknown>();
  const store = { get: async (k: string) => state.get(k) ?? null, set: async (k: string, v: unknown) => void state.set(k, v) };
  const { submitAnswers, humansView } = await import("../src/humans.ts");
  const { CONTEST } = await import("../src/contest/exam.ts");
  const { nightOf } = await import("../src/agents/nightWatch.ts");
  const { weekOf } = await import("../src/stats.ts");
  const now = Date.parse("2026-12-09T12:00:00Z");
  const night = nightOf(now, "07:00");
  state.set(CONTEST.exam(night), { tokens: [{ mint: "A" }] });
  assert.ok((await submitAnswers(store as never, "HOLDER", [{ mint: "A", verdict: "suspicious" }], "07:00", now)).ok);
  assert.ok((await submitAnswers(store as never, "TRADER", [{ mint: "A", verdict: "suspicious" }], "07:00", now)).ok);
  const week = weekOf(night);
  const r = await watchHolding(store as never, week, Date.parse(`${week}T00:00:00Z`) + 7 * 86_400_000, now + 3_600_000, async (w) => (w === "TRADER" ? 650_000 : 1_200_000));
  assert.deepEqual(r, { checked: 2, out: 1 });
  const watch = state.get(HOLD_WATCH(week)) as Record<string, { outAt?: number; min: number }>;
  assert.ok(watch.TRADER!.outAt && !watch.HOLDER!.outAt);
  // Read again: only what happened since, and the one out stays out.
  assert.deepEqual(await watchHolding(store as never, week, Date.parse(`${week}T00:00:00Z`) + 7 * 86_400_000, now + 3_600_000, async () => 0), { checked: 0, out: 1 });
  state.set(`followup:${night}`, { A: { symbol: "A", outcome: "dead" } });
  const view = await humansView(store as never, "07:00", "TRADER", now);
  assert.ok(!view.standings.some((s) => s.id.startsWith("TRAD")), "the trader is out of the week");
  assert.ok(view.standings.some((s) => s.id.startsWith("HOLD")));
  assert.equal(view.hold?.outAt, now + 3_600_000);
});
