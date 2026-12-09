import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { findPool, readLaunch } from "../src/chain/adopt.ts";
import { DAMM_V2_PROGRAM, DLMM_PROGRAM, fromRpc, parseLaunchpads } from "../src/chain/launchpads.ts";
import { PUMP_AMM_PROGRAM, PumpTape } from "../src/chain/pump.ts";
import { fromBase58 } from "../src/chain/pumpParse.ts";
import { setSolUsd } from "../src/chain/price.ts";
import { quoteOfPool, setQuoteUsd, solPerQuote, USDC } from "../src/chain/quotes.ts";
const WBTC = "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh";
import { raydiumFollower } from "../src/chain/stream.ts";

/**
 * Older coins that live in Meteora's DAMM v2 or DLMM pools without having graduated from Meteora's curve: found,
 * followed by pool address, their swaps read from the two vaults. Real mainnet DLMM swaps in MET/SOL (GYqytu...):
 * a buy (JyfcM8...) and a sell (4EfTFf...).
 */

const fixtures = JSON.parse(readFileSync(new URL("./fixtures/meteora-pools.json", import.meta.url), "utf8")) as Array<{ what: string; tx: any }>;
const raw = (what: string) => fixtures.find((f) => f.what === what)!.tx;
const parse = (what: string, ts = 0) => parseLaunchpads(fromRpc(raw(what), fromBase58), ts) as any[];

const MET = "METvsvVRapdj9cFLzq4Tr43xK4tAjQfwX76z3n6mWQL";
const DLMM_POOL = "GYqytuXSiX3GaPuCkLMY4jeRR3mAtyAuQqhD32d45g5y";
const TRADER = "MfDuWeqSHEqTFVYZ7LoexgAK9dxk7cy4DFJWjWMGVWa";
const WSOL = "So11111111111111111111111111111111111111112";

test("a DLMM swap is read from the pool's two reserves: SOL in is a buy, the trader owns the token account", () => {
  const [buy, ...more] = parse("dlmm:buy", 1_000);
  assert.equal(more.length, 0);
  assert.deepEqual([buy.kind, buy.venue, buy.mint, buy.pool, buy.user, buy.isBuy, buy.sol, buy.tokens], ["trade", "dlmm", MET, DLMM_POOL, TRADER, true, 2.440383485, 909.699876]);
  const [sell] = parse("dlmm:sell");
  assert.deepEqual([sell.isBuy, sell.sol, sell.tokens, sell.user], [false, 1.37770432, 514.280881, TRADER]);
  // The price it gives is the pool's: 0.00268 SOL a MET, as DexScreener showed at the time.
  assert.ok(Math.abs(buy.sol / buy.tokens - 0.00268) < 0.00001);
});

test("an adopted DLMM coin is followed on the by-address lane, and only its own pool's trades count", () => {
  const tape = new PumpTape();
  const follower = raydiumFollower(tape);
  tape.followRaydium = follower.follow;
  const now = Date.now();
  assert.equal(tape.adoptToken({ mint: MET, kind: "raydium", venue: "dlmm", pool: DLMM_POOL, creator: TRADER, createdAt: now - 30 * 86_400_000 }, now), true);
  assert.deepEqual(follower.dammPools(), [DLMM_POOL]);
  assert.equal(follower.pools.size, 0);
  // After a restart the tape hands the pool back with its venue, and it lands on the same lane.
  assert.deepEqual(raydiumFollower(tape).dammPools(), [DLMM_POOL]);

  const [buy] = parse("dlmm:buy", now - 2_000);
  const [sell] = parse("dlmm:sell", now - 1_000);
  tape.apply(buy, now);
  tape.apply(sell, now);
  // The same coin's trade in another DLMM pool is someone else's pool.
  tape.apply({ ...buy, pool: "3sVrUSPny3dHukHuBeivBp87rqGQ8heBdHA48iZEDmwG" }, now);
  const f = tape.facts(MET, now)!;
  assert.equal(f.buys, 1);
  assert.equal(f.sells, 1);
  assert.equal(f.venue, "dlmm");
});

test("findPool: a Meteora pool is taken when it is the coin's only SOL pool, never over the coin's own PumpSwap pool", async () => {
  const DAMM_POOL = "9x7WTWq66KbMC1w7AUX72khNg31nQmWRE4N4cDvJY7JT";
  const SWAP_POOL = "5hgao1gkk4742tsPbJaJoXtKViRNVYw6KPEn2Jvm4HaM";
  const WBTC_POOL = "A17Ssu23iAdcwLx5YkZ7QxpgdLptpcsegfL9dBZJPhx2";
  const owners: Record<string, string> = { [DLMM_POOL]: DLMM_PROGRAM, [DAMM_POOL]: DAMM_V2_PROGRAM, [WBTC_POOL]: DAMM_V2_PROGRAM, [SWAP_POOL]: PUMP_AMM_PROGRAM };
  const rpc = async <T,>(method: string, params: unknown[]): Promise<T | null> => {
    const a = params[0] as string;
    // A DAMM v2 pool whose creator is not Meteora's curve: not a graduation.
    if (method === "getAccountInfo") return { value: owners[a] ? { owner: owners[a], data: [Buffer.alloc(32).toString("base64"), "base64"] } : null } as T;
    return null;
  };
  const pair = (pool: string, usd: number, quote = WSOL, symbol = "SOL") => ({ pairAddress: pool, liquidity: { usd }, baseToken: { address: MET, symbol: "MET" }, quoteToken: { address: quote, symbol } });
  const dex = (pairs: unknown[]) => (async () => new Response(JSON.stringify(pairs))) as typeof fetch;

  const dlmm = await findPool(MET, rpc, dex([pair(DLMM_POOL, 400_000), pair(DAMM_POOL, 11_000)]));
  assert.deepEqual([dlmm?.kind, dlmm?.venue, dlmm?.pool, dlmm?.poolVenue], ["raydium", "dlmm", DLMM_POOL, undefined]);

  const own = await findPool(MET, rpc, dex([pair(DLMM_POOL, 400_000), pair(SWAP_POOL, 50_000)]));
  assert.deepEqual([own?.kind, own?.pool], ["pumpswap", SWAP_POOL]);

  const damm = await findPool(MET, rpc, dex([pair(DAMM_POOL, 11_000)]));
  assert.deepEqual([damm?.venue, damm?.pool], ["damm", DAMM_POOL]);

  // Against WBTC only (ETCHY's pool): not read, and the miss says why.
  let why = "";
  assert.equal(await findPool(MET, rpc, dex([pair(WBTC_POOL, 109_000, "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh", "WBTC")]), (r) => (why = r)), null);
  assert.match(why, /only against WBTC/);

  // Once WBTC has a price, the same pool is read, in SOL at that price; a $90 SOL sliver does not win over it.
  setSolUsd(150);
  setQuoteUsd(WBTC, 100_000);
  const SLIVER = DLMM_POOL;
  const wbtc = await findPool(MET, rpc, dex([pair(WBTC_POOL, 109_000, WBTC, "WBTC"), pair(SLIVER, 90)]));
  assert.deepEqual([wbtc?.venue, wbtc?.pool, wbtc?.quoteMint], ["damm", WBTC_POOL, WBTC]);
  assert.equal(quoteOfPool(WBTC_POOL), WBTC);
  assert.ok(Math.abs(solPerQuote(WBTC)! - 100_000 / 150) < 1e-6);
  assert.ok(Math.abs(solPerQuote(USDC)! - 1 / 150) < 1e-9);
});

test("a coin minted on its own and living in a DLMM pool: its launch is the mint's first transaction, no launch block claimed", async () => {
  const MINTER = "7Np41oeYqPefeNQEHSv1UDhYrehxin3NStELsSKCT4K2";
  const minted = { slot: 10, blockTime: 1_700_000_000, transaction: { signatures: ["mint-tx"], message: { accountKeys: [MINTER], instructions: [] } }, meta: { err: null, logMessages: [], innerInstructions: [], preTokenBalances: [], postTokenBalances: [] } };
  const buy = { ...raw("dlmm:buy"), slot: 20 };
  const history = async <T,>(): Promise<T | null> => ({ data: [minted, buy] }) as T;
  const read = await readLaunch(MET, { kind: "raydium", venue: "dlmm", pool: DLMM_POOL }, history, { backoffMs: 0 });
  assert.ok(read);
  assert.equal(read.creator, MINTER);
  assert.equal(read.createdAt, 1_700_000_000_000);
  assert.equal(read.createSlot, null);
  assert.deepEqual(read.trades.map((x) => [x.ev.kind, (x.ev as any).venue, (x.ev as any).isBuy]), [["trade", "dlmm", true]]);
  assert.equal(read.done, true);
});
