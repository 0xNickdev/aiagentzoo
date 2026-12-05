import assert from "node:assert/strict";
import { test } from "node:test";
import { Adopter, bondingCurveOf, historyRpc, historyUrl, readLaunch } from "../src/chain/adopt.ts";
import { checkToken } from "../src/chain/check.ts";
import { base58, PUMP_PROGRAM, PumpTape } from "../src/chain/pump.ts";

/**
 * A coin adopted after its launch, with its launch read oldest first from the mint's history (Helius's
 * getTransactionsForAddress): the first-second wallets, the launch bundle, the bundlers and the churn come from the
 * real launch, not zeros; a read that stops short keeps its numbers as of its last trade; a failed one says unknown.
 */

const MINT = "Gfur7siWmL1SjkBit3mA4rJ1PqBGJzje5ZwQZkqapump";
const wallet = (n: number) => base58(Buffer.alloc(32, n));
const CREATOR = wallet(7);
const SNIPERS = [wallet(11), wallet(12), wallet(13), wallet(14)];
const LATE = wallet(21);
const CHURNER = wallet(22);
const RECENT = wallet(23);

const str = (s: string) => {
  const b = Buffer.from(s);
  const len = Buffer.alloc(4);
  len.writeUInt32LE(b.length);
  return Buffer.concat([len, b]);
};
const u64 = (n: bigint) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(n);
  return b;
};
const key = (s: string) => {
  const ALPHA = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let n = 0n;
  for (const c of s) n = n * 58n + BigInt(ALPHA.indexOf(c));
  const out = Buffer.alloc(32);
  for (let i = 31; i >= 0; i--) {
    out[i] = Number(n & 0xffn);
    n >>= 8n;
  }
  return out;
};
const line = (disc: number[], body: Buffer) => `Program data: ${Buffer.concat([Buffer.from(disc), body]).toString("base64")}`;

const LAUNCH = Math.floor(Date.now() / 1000) - 3 * 86_400;
const create = line([27, 114, 169, 77, 222, 235, 99, 118], Buffer.concat([str("silk road"), str("SILK"), str("ipfs://x"), key(MINT), key(wallet(99)), key(CREATOR), key(CREATOR), u64(BigInt(LAUNCH))]));
const trade = (user: string, isBuy: boolean, tokensM: number, at: number, sol = 0.5) =>
  line([189, 219, 127, 211, 78, 230, 97, 238], Buffer.concat([key(MINT), u64(BigInt(Math.round(sol * 1e9))), u64(BigInt(tokensM) * 1_000_000n * 1_000_000n), Buffer.from([isBuy ? 1 : 0]), key(user), u64(BigInt(at)), u64(0n), u64(0n), u64(10_000_000_000n)]));
const tx = (sig: string, slot: number, at: number, logs: string[]) => ({ slot, blockTime: at, transaction: { signatures: [sig], message: { accountKeys: [CREATOR], instructions: [] } }, meta: { err: null, logMessages: logs } });

/** The coin's history, oldest first: the launch with the dev's buy, four snipers in its block, a late buyer, a churner. */
const HISTORY = [
  tx("s-create", 100, LAUNCH, [create, trade(CREATOR, true, 50, LAUNCH)]),
  ...SNIPERS.map((w, i) => tx(`s-snipe${i}`, 100, LAUNCH, [trade(w, true, 30, LAUNCH)])),
  tx("s-late", 140, LAUNCH + 20, [trade(LATE, true, 10, LAUNCH + 20)]),
  tx("s-ch1", 150, LAUNCH + 30, [trade(CHURNER, true, 5, LAUNCH + 30)]),
  tx("s-ch2", 151, LAUNCH + 31, [trade(CHURNER, false, 5, LAUNCH + 31)]),
  tx("s-ch3", 152, LAUNCH + 32, [trade(CHURNER, true, 5, LAUNCH + 32)]),
  tx("s-ch4", 153, LAUNCH + 33, [trade(CHURNER, false, 5, LAUNCH + 33)]),
  // Hours later: the first sniper sells out, then a recent buyer.
  tx("s-dump", 9_000, LAUNCH + 7_200, [trade(SNIPERS[0]!, false, 30, LAUNCH + 7_200)]),
  tx("s-recent", 9_500, LAUNCH + 9_000, [trade(RECENT, true, 1, LAUNCH + 9_000)]),
];

/** A fake RPC: the curve account is pump.fun's, its signatures newest first, and the history in pages of `size`. */
function chain(o: { size?: number; history?: "ok" | "missing" | "refuse-once" | "first-page-only"; emptyPool?: boolean } = {}) {
  const curve = bondingCurveOf(MINT);
  const calls = { history: 0, getTransaction: 0, sigs: 0 };
  let refused = false;
  const byTx = new Map(HISTORY.map((t) => [t.transaction.signatures[0]!, t]));
  const rpc = async <T,>(method: string, params: unknown[]): Promise<T | null> => {
    const a = params[0] as string;
    if (method === "getAccountInfo") return { value: a === curve ? { owner: PUMP_PROGRAM } : null } as T;
    if (method === "getSignaturesForAddress") {
      calls.sigs += 1;
      if (a !== curve) return [] as T;
      // The card's page has the latest two trades only, as a busy pool's would; the walk back to the opening has them all.
      const all = [...HISTORY].reverse().map((t) => ({ signature: t.transaction.signatures[0]!, slot: t.slot, blockTime: t.blockTime }));
      // emptyPool: the card's read found no trades at all (a dead coin read back to nothing).
      return ((params[1] as { limit: number }).limit === 1000 ? all : o.emptyPool ? [] : all.slice(0, 2)) as T;
    }
    if (method === "getTransaction") {
      calls.getTransaction += 1;
      return (byTx.get(a) ?? null) as T;
    }
    return null;
  };
  const history = async <T,>(method: string, params: unknown[]): Promise<T | null> => {
    assert.equal(method, "getTransactionsForAddress");
    const [address, p] = params as [string, { sortOrder: string; limit: number; transactionDetails: string; paginationToken?: string }];
    assert.equal(address, MINT);
    assert.equal(p.sortOrder, "asc");
    assert.equal(p.transactionDetails, "full");
    calls.history += 1;
    if (o.history === "missing") throw new Error("getTransactionsForAddress: Method not found");
    if (o.history === "refuse-once" && !refused) {
      refused = true;
      return null;
    }
    // A second page that never comes (timed out every time).
    if (o.history === "first-page-only" && p.paginationToken) return null;
    const from = p.paginationToken ? Number(p.paginationToken) : 0;
    const take = Math.min(p.limit, o.size ?? 1_000);
    const data = HISTORY.slice(from, from + take);
    return { data, paginationToken: from + take < HISTORY.length ? String(from + take) : null } as T;
  };
  return { rpc, history, calls };
}
const noDex = (async () => new Response("[]")) as typeof fetch;

test("an adopted coin's launch read oldest first: real first-second wallets, launch bundle, bundlers and churn, the latest trades not applied twice", async () => {
  const { rpc, history, calls } = chain({ history: "refuse-once" });
  const tape = new PumpTape();
  const a = new Adopter(tape, { rpc, history, fetchFn: noDex, gapMs: 0, backoffMs: 0 });
  assert.equal((await a.ensure(MINT, 5_000)).state, "tracked");
  await a.idle();
  // A refusal was tried again; the whole history fit in one page.
  assert.equal(calls.history, 2);
  const t = tape.token(MINT)!;
  // Its launch read gave the dev and the launch time: no search for the opening.
  assert.equal(t.creator, CREATOR);
  assert.equal(t.createdAt, LAUNCH * 1000);
  assert.equal(t.facts.creatorPending, undefined);
  assert.equal(calls.sigs, 1);
  // Both latest trades were already in the launch read: not read or counted again.
  assert.equal(calls.getTransaction, 0);
  const f = t.facts;
  assert.deepEqual(f.launch, { trades: 12, minutes: 150, whole: true });
  assert.equal(f.buys, 9);
  assert.equal(f.sells, 3);
  assert.equal(f.earlyWallets, 4);
  // The first sniper sold out hours later: three still hold 30M each.
  assert.equal(f.earlyHeld, 0.09);
  assert.equal(f.bundleWallets, 4);
  assert.equal(f.bundlers, 4);
  assert.equal(f.bundlesSince, null);
  assert.ok((f.washShare ?? 0) > 0);
  assert.equal(f.creatorSold, 0);
  assert.equal(f.serialSnipers, 0);
  // The first seconds as the x-ray lists them, and the launch bundle.
  const early = tape.earlyOf(MINT)!;
  assert.equal(early.length, 4);
  assert.ok(early.every((e) => e.bundle && e.afterSec === 0));
  assert.equal(t.bundle.length, 4);
  // The check reads them like a launch the stream saw; nothing about a window.
  const c = checkToken(MINT, t);
  assert.equal(c.facts!.earlyWallets, 4);
  assert.deepEqual(c.facts!.launch, { trades: 12, minutes: 150, whole: true });
  assert.ok(!c.notes.some((n) => n.includes("as of minute")));
});

test("a launch read that stops at its budget keeps what the first wallets held and the churn as of its last trade", async () => {
  const { rpc, history, calls } = chain({ size: 4 });
  const tape = new PumpTape();
  const a = new Adopter(tape, { rpc, history, fetchFn: noDex, gapMs: 0, backoffMs: 0, launchTxs: 8, launchPage: 4 });
  assert.equal((await a.ensure(MINT, 5_000)).state, "tracked");
  await a.idle();
  // Two pages of four, then the budget: the dump and the recent buy came from the latest-trades read instead.
  assert.equal(calls.history, 2);
  assert.equal(calls.getTransaction, 2);
  const f = tape.token(MINT)!.facts;
  assert.equal(f.launch?.whole, false);
  assert.equal(f.launch?.minutes, 1);
  assert.equal(f.earlyWallets, 4);
  // At minute one all four snipers held: the dump hours later is past an unread gap, so it is not netted against them.
  assert.equal(f.earlyHeld, 0.12);
  assert.equal(f.bundlers, 4);
  assert.equal(f.bundlersHeld, 0.12);
  // The trades read are counted, the dump and the recent buy included; the two churn trades in the gap are not.
  assert.equal(f.buys, 8);
  assert.equal(f.sells, 2);
  assert.equal(tape.earlyOf(MINT)!.find((e) => e.wallet === SNIPERS[0])!.held, 0.03);
  const c = checkToken(MINT, tape.token(MINT)!);
  assert.ok(c.notes.some((n) => n.includes("the first 1 min (8 trades)") && n.includes("as of minute 1")));
});

test("without a launch read the first wallets, the crew and the launch bundle are not known, never 0", async () => {
  for (const mode of ["missing", "none"] as const) {
    const { rpc, history, calls } = chain({ history: mode === "missing" ? "missing" : "ok" });
    const tape = new PumpTape();
    const a = new Adopter(tape, { rpc, ...(mode === "missing" ? { history } : {}), fetchFn: noDex, gapMs: 0, backoffMs: 0 });
    assert.equal((await a.ensure(MINT, 5_000)).state, "tracked");
    await a.idle();
    // A method the key does not have is asked once, not retried.
    assert.equal(calls.history, mode === "missing" ? 1 : 0);
    const t = tape.token(MINT)!;
    const f = t.facts;
    assert.equal(f.launch, null);
    assert.equal(f.earlyWallets, undefined);
    assert.equal(f.earlyHeld, undefined);
    assert.equal(f.creatorCrew, undefined);
    assert.equal(f.serialSnipers, undefined);
    // Bundles and churn are counted from the oldest trade read back, and say so.
    assert.equal(f.bundlesSince, (LAUNCH + 7_200) * 1000);
    const c = checkToken(MINT, t);
    assert.equal(c.facts!.earlyWallets, null);
    assert.equal(c.facts!.creatorCrew, null);
    assert.equal(c.facts!.launch, null);
    // The opening was searched for the old way, and found.
    assert.equal(t.creator, CREATOR);
  }
});

test("readLaunch reads the create first, skips what came before it, and the launch RPC is Helius's", async () => {
  const pre = tx("s-mint", 50, LAUNCH - 3_600, []);
  const pages = [pre, ...HISTORY.slice(0, 3)];
  const history = async <T,>(): Promise<T | null> => ({ data: pages, paginationToken: null }) as T;
  const r = (await readLaunch(MINT, { kind: "curve", pool: bondingCurveOf(MINT) }, history))!;
  assert.equal(r.creator, CREATOR);
  assert.equal(r.createSlot, 100);
  assert.equal(r.symbol, "SILK");
  // The mint was made an hour before its launch.
  assert.equal(r.mintCreatedAt, (LAUNCH - 3_600) * 1000);
  assert.equal(r.trades.length, 3);
  assert.equal(r.done, true);
  assert.equal(r.sigs.size, 4);
  // No create in what was read: no launch.
  assert.equal(await readLaunch(MINT, { kind: "curve", pool: "x" }, async <T,>() => ({ data: [pre], paginationToken: null }) as T), null);

  assert.equal(historyUrl({ HELIUS_API_KEY: "k" }), "https://mainnet.helius-rpc.com/?api-key=k");
  assert.equal(historyUrl({ SOLANA_RPC_URL: "https://mainnet.helius-rpc.com/?api-key=z" }), "https://mainnet.helius-rpc.com/?api-key=z");
  assert.equal(historyUrl({ SOLANA_RPC_URL: "https://api.mainnet-beta.solana.com" }), "");
  const answer = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as typeof fetch;
  assert.equal(await historyRpc("u", answer(429, {}))("m", []), null);
  assert.equal(await historyRpc("u", answer(200, { error: { code: -32429, message: "rate limited" } }))("m", []), null);
  await assert.rejects(historyRpc("u", answer(200, { error: { code: -32601, message: "Method not found" } }))("m", []), /Method not found/);
  assert.deepEqual(await historyRpc("u", answer(200, { result: { data: [] } }))("m", []), { data: [] });
});

test("a coin adopted before launch reads gets its launch read late on an x-ray, merged under its live trades, and it survives a restart", async () => {
  // Adopted the old way: no launch read, the latest trades and a live one on the tape.
  const before = chain();
  const old = new PumpTape();
  const a0 = new Adopter(old, { rpc: before.rpc, fetchFn: noDex, gapMs: 0, backoffMs: 0 });
  assert.equal((await a0.ensure(MINT, 5_000)).state, "tracked");
  await a0.idle();
  const now = Date.now();
  old.apply({ kind: "trade", mint: MINT, user: wallet(30), isBuy: true, sol: 0.5, tokens: 1e6, ts: now, curveSol: 10 }, now);
  assert.equal(old.token(MINT)!.facts.launch, null);
  assert.equal(a0.readLaunchOf(MINT), false);

  // After a deploy: the tape comes back from its snapshot, and the adopter has a launch reader now.
  for (const budget of [undefined, 4] as const) {
    const tape = new PumpTape();
    tape.load(old.snapshot());
    const { rpc, history, calls } = chain(budget ? { size: 4 } : {});
    const a = new Adopter(tape, { rpc, history, fetchFn: noDex, gapMs: 0, backoffMs: 0, ...(budget ? { launchTxs: budget, launchPage: budget } : {}) });
    assert.equal(a.readLaunchOf(MINT), true);
    // Asked again while it runs: still one read.
    assert.equal(a.readLaunchOf(MINT), true);
    await a.idle();
    assert.equal(calls.history, 1);
    assert.equal(a.readLaunchOf(MINT), false);
    const f = tape.token(MINT)!.facts;
    if (!budget) {
      // The launch up to the oldest trade the tape had, then its own: nothing twice, the live buy kept.
      assert.deepEqual(f.launch, { trades: 10, minutes: 120, whole: true });
      assert.equal(f.buys, 10);
      assert.equal(f.sells, 3);
      assert.equal(f.earlyWallets, 4);
      // The sniper who sold out hours later is netted: the tape had that sell.
      assert.equal(f.earlyHeld, 0.09);
      assert.equal(f.bundleWallets, 4);
      assert.equal(f.bundlers, 4);
      assert.equal(f.bundlersHeld, 0.09);
      assert.equal(f.bundlersPeak, 0.12);
      assert.equal(f.creatorSold, 0);
    } else {
      // Only the launch's first block read: what the snipers held then, and the window labelled.
      assert.equal(f.launch?.whole, false);
      assert.equal(f.earlyWallets, 3);
      assert.equal(f.earlyHeld, 0.09);
      assert.equal(f.buys, 6);
    }
    assert.equal(tape.token(MINT)!.creator, CREATOR);
    // A restart keeps the launch read, the window's numbers with it.
    const again = new PumpTape();
    again.load(tape.snapshot());
    assert.deepEqual(again.token(MINT)!.facts, tape.token(MINT)!.facts);
    assert.equal(again.launchWanted(MINT), null);
  }
});

test("a coin adopted with nothing read back (0 buyers, 0 trades) gets its whole launch late, and a page that never comes keeps what was read", async () => {
  for (const mode of ["ok", "first-page-only"] as const) {
    // Adopted dead: the card's read found no trades, so the tape holds the coin with 0 buyers.
    const before = chain({ emptyPool: true });
    const old = new PumpTape();
    const a0 = new Adopter(old, { rpc: before.rpc, fetchFn: noDex, gapMs: 0, backoffMs: 0 });
    assert.equal((await a0.ensure(MINT, 5_000)).state, "tracked");
    await a0.idle();
    assert.equal(old.token(MINT)!.facts.buyers, 0);
    assert.equal(old.token(MINT)!.facts.launch, null);

    const tape = new PumpTape();
    tape.load(old.snapshot());
    const { rpc, history } = chain({ emptyPool: true, history: mode, size: 6 });
    const logs: string[] = [];
    const a = new Adopter(tape, { rpc, history, fetchFn: noDex, gapMs: 0, backoffMs: 0, launchPage: 6, log: (m) => logs.push(m) });
    assert.equal(a.readLaunchOf(MINT), true);
    await a.idle();
    const f = tape.token(MINT)!.facts;
    assert.ok(logs.some((m) => m.includes("late launch read,") && m.includes("merged")), logs.join("\n"));
    assert.equal(f.earlyWallets, 4);
    assert.equal(f.bundleWallets, 4);
    if (mode === "ok") {
      // Nothing on the tape to cut at: every launch trade is new.
      assert.deepEqual(f.launch, { trades: 12, minutes: 150, whole: true });
      assert.equal(f.buys, 9);
      assert.equal(f.sells, 3);
      assert.equal(f.earlyHeld, 0.09);
    } else {
      // The second page timed out: the first six transactions stand, labelled as the first minute.
      assert.ok(logs.some((m) => m.includes("page 2 not answered after 6 transactions, kept what was read")), logs.join("\n"));
      assert.deepEqual(f.launch, { trades: 6, minutes: 1, whole: false });
      assert.equal(f.buys, 6);
      assert.equal(f.earlyHeld, 0.12);
    }
  }
});
