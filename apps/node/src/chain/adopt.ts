import { DAMM_V2_PROGRAM, DBC_POOL_AUTHORITY, DBC_PROGRAM, DLMM_PROGRAM, fromRpc, LAUNCHLAB_PROGRAM, parseLaunchpads, RAYDIUM_AMM_PROGRAM, RAYDIUM_CPMM_PROGRAM, type RpcTx } from "./launchpads.ts";
import { firstSeen, programAddress, readPoolMeta } from "./poolMeta.ts";
import { base58, fromBase58, parsePumpLogs, PUMP_AMM_PROGRAM, PUMP_PROGRAM, type PumpEvent, type Venue } from "./pumpParse.ts";
import type { DexRead, PumpTape } from "./pump.ts";
import { ensureQuotePool } from "./quotes.ts";

/**
 * A coin asked about that launched before the stream watched: found and read from the chain on demand, then kept on
 * the tape and followed live like a launch the stream saw. Its main pool (DexScreener's pairs, checked against the
 * pool account's owner, or the Raydium programs' accounts by mint), the pool's opening transaction (creator, when),
 * the mint's own birth when its history is short, name, symbol and supply, and the pool's most recent swaps.
 *
 * One coin at a time, a short queue, and a miss is not asked again for ten minutes: a burst of x-rays for coins
 * nobody launched cannot run the RPC dry. Raydium AMM v4 and CPMM, PumpSwap, Meteora's DAMM v2, and the pump.fun,
 * LaunchLab and Meteora curves: what the stream reads. A LaunchLab coin found in its Raydium pool, or a Meteora coin in
 * its DAMM v2 pool, is adopted as that launchpad's coin, graduated, not as a launch into the pool.
 *
 * With a Helius key its launch is read too: the mint's history oldest first (getTransactionsForAddress), a few pages
 * of whole transactions, applied before its latest trades so the first-second wallets, the launch bundle, the bundlers,
 * the creator's crew and the churn come from the real launch, as for a coin the stream saw. Without it, or when that
 * read fails, those stay "not on record", never 0.
 */

/** A coin's launch as the long memory kept it. */
export interface Known {
  creator: string;
  createdAt: number;
  name?: string;
  symbol?: string;
}

type Rpc = <T>(method: string, params: unknown[]) => Promise<T | null>;

const WSOL = "So11111111111111111111111111111111111111112";

export type AdoptState =
  | { state: "tracked" }
  | { state: "reading"; etaSec: number }
  | { state: "missed"; reason: string }
  | { state: "busy" };

export interface AdoptOptions {
  rpc: Rpc;
  fetchFn?: typeof fetch;
  /** Most recent pool transactions read back for buyers, sells and price. */
  backfill?: number;
  /** Trades read before the card goes up, how many at once, and how long the opening is searched for. */
  firstTrades?: number;
  batch?: number;
  openingMs?: number;
  /** Pages of 1,000 signatures walked back to the pool's opening; a busier pool keeps its opening unknown. */
  pages?: number;
  /** Gap between transaction reads. */
  gapMs?: number;
  missMs?: number;
  /** First wait of the 429 backoff (then doubled), and the wait before a failed read-back is tried again. */
  backoffMs?: number;
  retryMs?: number;
  retries?: number;
  /** Coins waiting behind the one being read; more are told to come back. */
  maxQueue?: number;
  /**
   * An RPC that answers Helius's getTransactionsForAddress, for the launch read; without one the launch is not read.
   * It answers null on a refusal worth trying again (429, a timeout) and throws on one that is not (method missing).
   */
  history?: Rpc;
  /** Transactions of the launch read at most (10 Helius credits per 100), per page, and how long it may take in all. */
  launchTxs?: number;
  launchPage?: number;
  launchMs?: number;
  log?: (m: string) => void;
}

type Pair = { chainId?: string; dexId?: string; pairAddress?: string; pairCreatedAt?: number; priceUsd?: string; marketCap?: number; fdv?: number; baseToken?: { address?: string; symbol?: string }; quoteToken?: { address?: string; symbol?: string }; liquidity?: { usd?: number; base?: number; quote?: number }; txns?: { h24?: { buys?: number; sells?: number } } };

/** DexScreener's numbers for a pool: price, cap, the SOL side of its liquidity, the day's buys and sells. */
export function dexReadOf(p: Pair, now = Date.now()): DexRead {
  const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : typeof x === "string" && x && Number.isFinite(Number(x)) ? Number(x) : null);
  return {
    priceUsd: num(p.priceUsd),
    mcapUsd: num(p.marketCap ?? p.fdv),
    liquidityUsd: num(p.liquidity?.usd),
    // The SOL side of the pool; a pool against WBTC or USDC has none.
    poolSol: num(p.quoteToken?.address === WSOL ? p.liquidity?.quote : p.baseToken?.address === WSOL ? p.liquidity?.base : null),
    buys24h: num(p.txns?.h24?.buys),
    sells24h: num(p.txns?.h24?.sells),
    at: now,
  };
}

/**
 * An RPC call that the public endpoint may refuse with 429 (rpcRead then answers null): tried again after 1, 2, 4
 * and 8 seconds before giving up. `baseMs` 0 in tests.
 */
export async function patient<T>(call: () => Promise<T | null>, baseMs = 1_000, tries = 5): Promise<T | null> {
  for (let i = 0; i < tries; i++) {
    const r = await call().catch(() => null);
    if (r !== null && r !== undefined) return r;
    if (i < tries - 1) await sleep(baseMs * 2 ** i);
  }
  return null;
}
type Sig = { signature: string; blockTime?: number | null; err?: unknown; slot?: number };
type Tx = RpcTx & { slot?: number; blockTime?: number | null; meta: RpcTx["meta"] & { err?: unknown; logMessages?: string[] | null } };

const sleep = (ms: number) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());


/** Where a coin trades, as the adopter reads it: a Raydium pool, a PumpSwap pool, or a launchpad's curve. */
export interface Where {
  kind: "raydium" | "pumpswap" | "curve";
  /** Undefined is pump.fun (its curve, or PumpSwap after graduation). */
  venue?: Venue;
  /** The pool or curve account: its signatures are the coin's trades. */
  pool: string;
  /** A launchpad coin trading in the pool it graduated to: the pool's own program (venue is then the launchpad's). */
  poolVenue?: Venue;
  /** That launchpad's curve account, where the launch itself is; for Meteora found from the migration when needed. */
  curve?: string;
  listedAt: number | null;
  dex?: DexRead;
  /** The pool trades the coin against this token, not SOL: its trades are read in SOL at that token's price now. */
  quoteMint?: string;
}

/** Which program owns an account, and so what it is. */
const OWNERS: Record<string, Pick<Where, "kind" | "venue">> = {
  [RAYDIUM_AMM_PROGRAM]: { kind: "raydium", venue: "raydium" },
  [RAYDIUM_CPMM_PROGRAM]: { kind: "raydium", venue: "cpmm" },
  [DAMM_V2_PROGRAM]: { kind: "raydium", venue: "damm" },
  [DLMM_PROGRAM]: { kind: "raydium", venue: "dlmm" },
  [PUMP_AMM_PROGRAM]: { kind: "pumpswap" },
  [PUMP_PROGRAM]: { kind: "curve" },
  [LAUNCHLAB_PROGRAM]: { kind: "curve", venue: "launchlab" },
  [DBC_PROGRAM]: { kind: "curve", venue: "dbc" },
};

async function ownerOf(address: string, rpc: Rpc): Promise<{ owner: string; size: number } | null> {
  const a = await rpc<{ value?: { owner?: string; space?: number; data?: [string, string] } | null }>("getAccountInfo", [address, { encoding: "base64", dataSlice: { offset: 0, length: 0 } }]).catch(() => null);
  return a?.value?.owner ? { owner: a.value.owner, size: a.value.space ?? 0 } : null;
}

/** LaunchLab's curve for a mint against SOL: pool_state, seeds ["pool", base_mint, quote_mint] (raydium_launchpad IDL). */
export const launchLabPoolOf = (mint: string) => programAddress([Buffer.from("pool"), fromBase58(mint), fromBase58(WSOL)], LAUNCHLAB_PROGRAM);

/** Where a DAMM v2 pool keeps its creator (cp_amm's Pool, a fixed layout: 8-byte discriminator, then 640 bytes before it). */
const DAMM_CREATOR_AT = 648;

/**
 * Whether a pool is a launchpad coin's graduation: a Raydium pool whose mint has a LaunchLab curve against SOL, or a
 * DAMM v2 pool whose creator is Meteora's curve (every pool its migration opens names the curve's authority).
 */
export async function graduatedFrom(mint: string, w: Where, rpc: Rpc): Promise<Pick<Where, "venue" | "poolVenue" | "curve"> | null> {
  if (w.venue === "raydium" || w.venue === "cpmm") {
    const curve = launchLabPoolOf(mint);
    const o = await ownerOf(curve, rpc);
    return o?.owner === LAUNCHLAB_PROGRAM ? { venue: "launchlab", poolVenue: w.venue, curve } : null;
  }
  if (w.venue === "damm") {
    const a = await rpc<{ value?: { data?: [string, string] } | null }>("getAccountInfo", [w.pool, { encoding: "base64", dataSlice: { offset: DAMM_CREATOR_AT, length: 32 } }]).catch(() => null);
    const raw = a?.value?.data?.[0] ? Buffer.from(a.value.data[0], "base64") : null;
    return raw?.length === 32 && base58(raw) === DBC_POOL_AUTHORITY ? { venue: "dbc", poolVenue: "damm" } : null;
  }
  return null;
}

/** pump.fun's bonding curve account for a mint. */
export const bondingCurveOf = (mint: string) => programAddress([Buffer.from("bonding-curve"), fromBase58(mint)], PUMP_PROGRAM);

/**
 * Where the coin trades now: the deepest pair DexScreener lists whose account one of the programs we read owns
 * (Raydium AMM v4 and CPMM, PumpSwap, pump.fun's curve, LaunchLab, Meteora's curve, DAMM v2 and DLMM). Pools only
 * against SOL, as their readers count the SOL vault. A Raydium or Meteora pool that is no launchpad's graduation (an
 * older coin living in DLMM, say) is taken only when no pool of the coin's own launchpad is listed, the deepest of them:
 * a pump.fun coin with a side pool in DLMM is still read from PumpSwap. Without DexScreener: pump.fun's curve account, then the Raydium
 * pools by mint. `why` hears what kept a listed pool out, for the miss the reader is told.
 */
export async function findPool(mint: string, rpc: Rpc, fetchFn: typeof fetch = fetch, why?: (reason: string) => void): Promise<Where | null> {
  try {
    const r = await fetchFn(`https://api.dexscreener.com/token-pairs/v1/solana/${mint}`, { signal: AbortSignal.timeout(6_000) });
    const pairs = r.ok ? ((await r.json()) as Pair[]) : [];
    // Every pool of the coin (token-pairs; the tokens endpoint gives one), deepest first, those against SOL ahead.
    const isSol = (p: Pair) => p.quoteToken?.address === WSOL || p.baseToken?.address === WSOL;
    const listed = (Array.isArray(pairs) ? pairs : []).filter((p) => p.pairAddress).sort((a, b) => (b.liquidity?.usd ?? 0) - (a.liquidity?.usd ?? 0));
    let side: Where | null = null;
    let notSol: string | null = null;
    // A SOL pool goes first unless it is a sliver next to the coin's real market (a $90 SOL pool beside $18K in WBTC).
    const deepest = listed[0]?.liquidity?.usd ?? 0;
    const solFirst = listed.filter((p) => isSol(p) && (p.liquidity?.usd ?? 0) >= deepest * 0.2);
    const order = [...solFirst.slice(0, 4), ...listed.filter((p) => !solFirst.includes(p)).slice(0, 4)];
    for (const p of order) {
      const o = await ownerOf(p.pairAddress!, rpc);
      const what = o ? OWNERS[o.owner] : undefined;
      if (!what) continue;
      let quote: string | undefined;
      if (what.kind === "raydium" && !isSol(p)) {
        // Against USDC, WBTC or a tokenized stock: read in SOL at that token's price, when it has one.
        const other = p.quoteToken?.address === mint ? p.baseToken : p.quoteToken;
        if (!other?.address || !(await ensureQuotePool(p.pairAddress!, other.address, fetchFn))) {
          notSol ??= other?.symbol || "another token";
          continue;
        }
        quote = other.address;
      }
      const w: Where = { ...what, pool: p.pairAddress!, listedAt: p.pairCreatedAt ?? null, dex: dexReadOf(p), ...(quote ? { quoteMint: quote } : {}) };
      // A DAMM pool may be a Meteora coin's graduation, a Raydium pool a LaunchLab coin's.
      const grad = what.kind === "raydium" && what.venue !== "dlmm" ? await graduatedFrom(mint, w, rpc) : null;
      if (grad) return { ...w, ...grad };
      // A pool that is no launchpad's graduation (a Raydium or Meteora pool someone opened) waits behind the coin's
      // own curve or PumpSwap pool; among such pools the deepest is taken.
      if (what.kind === "raydium") {
        side ??= w;
        continue;
      }
      return w;
    }
    if (side) return side;
    if (notSol) why?.(`it trades only against ${notSol}; we read pools against SOL`);
  } catch {
    /* read the chain instead */
  }
  const curve = bondingCurveOf(mint);
  const o = await ownerOf(curve, rpc);
  if (o?.owner === PUMP_PROGRAM) return { kind: "curve", pool: curve, listedAt: null };
  // The pool accounts that hold this mint, AMM v4 (coin mint at 400, pc at 432) and CPMM (token 0 at 168, 1 at 200).
  const scans: Array<[string, Venue, number, number]> = [
    [RAYDIUM_CPMM_PROGRAM, "cpmm", 168, 200],
    [RAYDIUM_AMM_PROGRAM, "raydium", 400, 432],
  ];
  for (const [program, venue, a, b] of scans) {
    for (const [mine, other] of [
      [a, b],
      [b, a],
    ] as const) {
      const found = await rpc<Array<{ pubkey: string }>>("getProgramAccounts", [program, { encoding: "base64", dataSlice: { offset: 0, length: 0 }, filters: [{ memcmp: { offset: mine, bytes: mint } }, { memcmp: { offset: other, bytes: WSOL } }] }]).catch(() => null);
      if (found?.[0]?.pubkey) return { kind: "raydium", venue, pool: found[0].pubkey, listedAt: null };
    }
  }
  return null;
}

/** A Meteora pool a coin may live in without having launched on Meteora's curve: its launch can be anywhere. */
const ANY_LAUNCH = (v: Venue | undefined) => v === "damm" || v === "dlmm";

/** The events of one transaction as the stream would read them: pump.fun and PumpSwap from their logs, the rest whole. */
function eventsOf(w: Pick<Where, "kind" | "venue">, tx: Tx, ts: number): PumpEvent[] {
  const logs = () => parsePumpLogs(tx.meta?.logMessages ?? []).map((e) => (e.kind === "trade" || e.kind === "swap" ? { ...e, ts: e.ts || ts } : e));
  const fromLogs = w.kind === "pumpswap" || (w.kind === "curve" && !w.venue);
  if (fromLogs) return logs();
  // A coin in a Meteora pool may have launched on pump.fun: its launch is read from the logs as well.
  return ANY_LAUNCH(w.venue) ? [...logs(), ...parseLaunchpads(fromRpc(tx, fromBase58), ts)] : parseLaunchpads(fromRpc(tx, fromBase58), ts);
}

/** Whether an event is one of this coin's trades where it trades now. */
function isTrade(w: Where, mint: string, ev: PumpEvent): boolean {
  if (w.kind === "pumpswap") return ev.kind === "swap" && ev.pool === w.pool;
  if (ev.kind !== "trade" || ev.mint !== mint) return false;
  // In the pool it graduated to: only that pool's trades, not the curve's or another pool's.
  if (w.poolVenue) return ev.venue === w.poolVenue && ev.pool === w.pool;
  return w.kind === "raydium" ? ev.venue === w.venue : true;
}

/** One page of getTransactionsForAddress with transactionDetails "full". */
type HistoryPage = { data?: Tx[]; paginationToken?: string | null };

/** What the oldest-first read of a coin's history found: its launch and the trades after it, in order. */
export interface LaunchRead {
  creator: string;
  createdAt: number;
  createSlot: number | null;
  /** The mint's first transaction, when it came well before the launch (a coin made first, its pool opened later). */
  mintCreatedAt: number | null;
  name?: string;
  symbol?: string;
  quote?: string;
  platform?: string;
  supply?: number;
  mayhem?: boolean;
  trades: Array<{ ev: PumpEvent; tx: string; slot?: number }>;
  /** Every transaction read, so the latest-trades read does not apply one twice. */
  sigs: Set<string>;
  /** The last transaction read: its time (ms) and slot. */
  to: number;
  lastSlot: number;
  /** The history ran out: every transaction of the coin was read. */
  done: boolean;
}

/**
 * A coin's launch from its mint's history, oldest first, in pages of whole transactions: the create event, then its
 * trades, until the budget or the time runs out. Each event read the way the stream reads it. Null when the history
 * could not be read or holds no launch of this mint (a pool opened on an older coin past the budget).
 */
export async function readLaunch(mint: string, w: Pick<Where, "kind" | "venue" | "pool">, history: Rpc, o: { txs?: number; page?: number; ms?: number; backoffMs?: number; log?: (m: string) => void } = {}): Promise<LaunchRead | null> {
  const budget = o.txs ?? 3_000;
  const size = Math.min(1_000, o.page ?? 1_000);
  const until = Date.now() + (o.ms ?? 12_000);
  const backoff = o.backoffMs ?? 1_000;
  // A pump.fun coin launched on pump.fun's curve, wherever it trades now: read from its logs. Any other from its instructions.
  const opening: Pick<Where, "kind" | "venue"> = w.kind === "pumpswap" || (w.kind === "curve" && !w.venue) ? { kind: "curve" } : { kind: w.kind, ...(w.venue ? { venue: w.venue } : {}) };
  const out: LaunchRead = { creator: "", createdAt: 0, createSlot: null, mintCreatedAt: null, trades: [], sigs: new Set(), to: 0, lastSlot: 0, done: false };
  let firstAt: number | null = null;
  let token: string | undefined;
  let read = 0;
  while (read < budget && Date.now() < until) {
    const params = { transactionDetails: "full", sortOrder: "asc", limit: Math.min(size, budget - read), encoding: "json", maxSupportedTransactionVersion: 1, commitment: "confirmed", filters: { status: "succeeded" }, ...(token ? { paginationToken: token } : {}) };
    let page: HistoryPage | null = null;
    // A refusal is tried again after 1, 2 and 4 seconds; an error that is not a refusal ends the read.
    for (let i = 0; i < 4 && !page && Date.now() < until; i++) {
      if (i) await sleep(backoff * 2 ** (i - 1));
      try {
        page = await history<HistoryPage>("getTransactionsForAddress", [mint, params]);
      } catch (e) {
        o.log?.(`launch read ${mint}: ${(e as Error).message}`);
        return null;
      }
    }
    if (!page || !Array.isArray(page.data)) {
      // A page that did not come (refused, timed out, the time spent): what was read stands, short of the whole.
      o.log?.(`launch read ${mint}: page ${Math.round(read / size) + 1} not answered after ${read} transactions${out.creator ? ", kept what was read" : ""}`);
      break;
    }
    for (const tx of page.data) {
      const sig = (tx.transaction as { signatures?: string[] }).signatures?.[0];
      if (!sig || tx.meta?.err) continue;
      out.sigs.add(sig);
      const ts = (tx.blockTime ?? 0) * 1000;
      firstAt ??= ts || null;
      out.to = Math.max(out.to, ts);
      out.lastSlot = Math.max(out.lastSlot, tx.slot ?? 0);
      // A coin in a Meteora pool that no launchpad made: minted on its own, its pool opened after. Its launch is the
      // mint's first transaction, signed by whoever minted it; no launch block, so no launch bundle is claimed.
      if (!out.creator && out.sigs.size === 1 && ANY_LAUNCH(w.venue) && !eventsOf(opening, tx, ts).some((e) => e.kind === "create" && e.mint === mint)) {
        const signer = tx.transaction.message.accountKeys[0];
        if (signer) Object.assign(out, { creator: signer, createdAt: ts, createSlot: null });
      }
      for (const ev of eventsOf(opening, tx, ts)) {
        if (ev.kind === "create" && ev.mint === mint && !out.creator) {
          Object.assign(out, { creator: ev.creator, createdAt: ev.ts || ts, createSlot: tx.slot ?? null, ...(ev.name ? { name: ev.name } : {}), ...(ev.symbol ? { symbol: ev.symbol } : {}), ...(ev.quote ? { quote: ev.quote } : {}), ...(ev.platform ? { platform: ev.platform } : {}), ...(ev.supply ? { supply: ev.supply } : {}), ...(ev.mayhem ? { mayhem: true } : {}) });
          continue;
        }
        // Trades before the launch are not the launch's; a PumpSwap swap counts only in the pool the coin trades in now.
        if (!out.creator) continue;
        if ((ev.kind === "trade" && ev.mint === mint) || (ev.kind === "swap" && w.kind === "pumpswap" && ev.pool === w.pool)) out.trades.push({ ev, tx: sig, ...(tx.slot ? { slot: tx.slot } : {}) });
      }
    }
    read += page.data.length;
    token = page.paginationToken ?? undefined;
    if (!token || !page.data.length) {
      out.done = true;
      break;
    }
  }
  if (!out.creator) {
    if (read) o.log?.(`launch read ${mint}: no launch of this mint in its first ${read} transactions`);
    return null;
  }
  if (firstAt !== null && firstAt < out.createdAt - 60_000) out.mintCreatedAt = firstAt;
  return out;
}

/**
 * An RPC for the launch read: answers null on a refusal worth trying again (429, a timeout, a server error) and throws
 * on an answer that says the method is not there for this key, so the read stops at once.
 */
export function historyRpc(url: string, fetchFn: typeof fetch = fetch, log?: (m: string) => void): Rpc {
  return async <T,>(method: string, params: unknown[]): Promise<T | null> => {
    let body: { result?: T; error?: { code?: number; message?: string } };
    const started = Date.now();
    try {
      // A page of whole transactions can be ten megabytes: room to fetch and parse it on a busy node.
      const r = await fetchFn(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(45_000) });
      if (r.status === 429 || r.status >= 500) {
        log?.(`${method}: HTTP ${r.status}`);
        return null;
      }
      body = (await r.json()) as typeof body;
    } catch (e) {
      log?.(`${method}: ${(e as Error).name === "TimeoutError" ? "timed out" : (e as Error).message} after ${Math.round((Date.now() - started) / 1000)} s`);
      return null;
    }
    if (body.error) {
      const m = body.error.message ?? "";
      log?.(`${method}: ${m || body.error.code}`);
      if (body.error.code === 429 || /rate|too many/i.test(m)) return null;
      throw new Error(`${method}: ${m || body.error.code}`);
    }
    return body.result ?? null;
  };
}

/** Where the launch read is sent: Helius, by its key or an RPC URL that is Helius's. Empty without one. */
export function historyUrl(env: Record<string, string | undefined> = process.env): string {
  if (env.HELIUS_API_KEY) return `https://mainnet.helius-rpc.com/?api-key=${env.HELIUS_API_KEY}`;
  const url = env.SOLANA_RPC_URL ?? "";
  return url.includes("helius-rpc.com") ? url : "";
}

export class Adopter {
  private readonly rpc: Rpc;
  private readonly fetchFn: typeof fetch;
  private readonly tape: PumpTape;
  private readonly backfillN: number;
  private readonly pages: number;
  private readonly gapMs: number;
  private readonly missMs: number;
  private readonly maxQueue: number;
  private readonly backoffMs: number;
  private readonly retryMs: number;
  private readonly retries: number;
  private readonly log: (m: string) => void;
  private readonly queue: string[] = [];
  private readonly missed = new Map<string, { at: number; reason: string }>();
  private current: { mint: string; startedAt: number; stage: Stage; stageAt: number; batchesLeft: number } | null = null;
  private readonly waiters = new Map<string, Array<() => void>>();
  /** Seconds one coin takes to a usable card, as the last ones took; a first guess before any. */
  private took = 8;
  /** The slow work (the rest of the read-back, the search for the opening), one job at a time, behind the cards. */
  private readonly slow: Array<() => Promise<void>> = [];
  private slowRunning = false;
  private readonly batch: number;
  private readonly firstN: number;
  private readonly openingMs: number;
  private readonly history: Rpc | null;
  private readonly launchTxs: number;
  private readonly launchPage: number;
  private readonly launchMs: number;

  constructor(tape: PumpTape, o: AdoptOptions) {
    this.tape = tape;
    this.rpc = o.rpc;
    this.fetchFn = o.fetchFn ?? fetch;
    this.backfillN = o.backfill ?? 200;
    this.firstN = Math.min(this.backfillN, o.firstTrades ?? 50);
    this.batch = o.batch ?? 15;
    this.pages = o.pages ?? 32;
    this.gapMs = o.gapMs ?? 100;
    this.missMs = o.missMs ?? 10 * 60_000;
    this.maxQueue = o.maxQueue ?? 3;
    this.backoffMs = o.backoffMs ?? 1_000;
    this.retryMs = o.retryMs ?? 60_000;
    this.retries = o.retries ?? 3;
    this.openingMs = o.openingMs ?? 3 * 60_000;
    this.history = o.history ?? null;
    this.launchTxs = o.launchTxs ?? 3_000;
    // 500 a page: a page of 1,000 whole transactions ran to 12 MB on a busy launch (FBisTd..., 5 Dec).
    this.launchPage = o.launchPage ?? 500;
    this.launchMs = o.launchMs ?? 12_000;
    this.log = o.log ?? (() => {});
  }

  /** After a restart: tries again to read the past trades of adopted coins that came back partial. */
  async resume(): Promise<void> {
    for (const c of this.tape.unreadAdopted()) await this.readBack(c.mint, { kind: c.kind, ...(c.venue ? { venue: c.venue } : {}), ...(c.poolVenue ? { poolVenue: c.poolVenue } : {}), pool: c.pool, listedAt: null }, null, null, 0).catch(() => {});
  }

  /** Launch reads asked for, by mint: when, and whether one is still waiting or running. One per coin per `missMs`. */
  private readonly launchAsked = new Map<string, { at: number; pending: boolean }>();

  /**
   * A coin adopted before launch reads existed (or whose read failed) is still on the tape without its launch: when
   * someone x-rays it, its launch is read once in the slow lane, within the same budget, and merged into what the tape
   * holds. True while that read is waiting or running.
   */
  readLaunchOf(mint: string, now = Date.now()): boolean {
    const asked = this.launchAsked.get(mint);
    if (asked?.pending) return true;
    if (!this.history || this.current?.mint === mint) return false;
    const w = this.tape.launchWanted(mint);
    // A read that failed is asked again after two minutes, not ten: nobody waits on this one but the next x-ray.
    if (!w || (asked && now - asked.at < Math.min(this.missMs, LATE_RETRY_MS))) return false;
    if (this.launchAsked.size > 5_000) this.launchAsked.clear();
    const entry = { at: now, pending: true };
    this.launchAsked.set(mint, entry);
    this.later(async () => {
      try {
        // Behind the cards, so it may take its time: a minute, not the card's twelve seconds.
        const launch = await readLaunch(mint, w, this.history!, { txs: this.launchTxs, page: this.launchPage, ms: Math.max(this.launchMs, LATE_MS), backoffMs: this.backoffMs, log: this.log }).catch((e: Error) => {
          this.log(`adopt ${mint}: late launch read failed: ${e.message}`);
          return null;
        });
        const merged = launch ? this.tape.mergeLaunch(mint, launch) : null;
        this.log(`adopt ${mint}: late launch read, ${merged ? `${merged.trades} trades merged${merged.whole ? ", whole" : ""}` : launch ? "already read" : "not read"}`);
      } catch (e) {
        this.log(`adopt ${mint}: late launch merge failed: ${(e as Error).message}`);
      } finally {
        entry.pending = false;
      }
    });
    return true;
  }

  /** True while a launch read asked for by `readLaunchOf` is waiting or running; starts nothing. */
  launchPending(mint: string): boolean {
    return this.launchAsked.get(mint)?.pending === true;
  }

  /** Where this coin stands, without starting anything. */
  state(mint: string, now = Date.now()): AdoptState | null {
    if (this.tape.has(mint) && this.current?.mint !== mint) return { state: "tracked" };
    if (this.current?.mint === mint) return { state: "reading", etaSec: this.leftOfCurrent(now) };
    const at = this.queue.indexOf(mint);
    if (at >= 0) return { state: "reading", etaSec: Math.round((this.current ? this.leftOfCurrent(now) : 0) + this.took * (at + 1)) };
    const miss = this.missed.get(mint);
    if (miss && now - miss.at < this.missMs) return { state: "missed", reason: miss.reason };
    return null;
  }

  /** Seconds the coin being read still needs, from the stage it is in: what that stage usually takes, less its time so far, plus the stages after. */
  private leftOfCurrent(now: number): number {
    const c = this.current!;
    const after = STAGES.slice(STAGES.indexOf(c.stage) + 1).reduce((n, st) => n + (st === "trades" ? STAGE_SEC.trades * Math.max(1, Math.ceil(this.firstN / this.batch)) : STAGE_SEC[st]), 0);
    const here = c.stage === "trades" ? STAGE_SEC.trades * Math.max(1, c.batchesLeft) : STAGE_SEC[c.stage];
    return Math.max(1, Math.round(Math.max(0.5, here - (now - c.stageAt) / 1000) + after));
  }

  private stage(stage: Stage, batchesLeft = 0): void {
    if (this.current) Object.assign(this.current, { stage, stageAt: Date.now(), batchesLeft });
  }

  /** Queues slow work behind the cards; one job at a time. */
  private later(job: () => Promise<void>): void {
    this.slow.push(job);
    if (this.slowRunning) return;
    this.slowRunning = true;
    void (async () => {
      while (this.slow.length) await this.slow.shift()!().catch(() => {});
      this.slowRunning = false;
    })();
  }

  /** Waits until the slow lane is empty (for tests and shutdown). */
  async idle(): Promise<void> {
    while (this.slowRunning || this.slow.length) await sleep(5);
  }

  /** Asks for the coin to be read; says where it stands. */
  /** What the long memory already knows of a coin: then its opening is not searched for. */
  private readonly known = new Map<string, Known>();

  request(mint: string, now = Date.now(), known?: Known): AdoptState {
    if (known) this.known.set(mint, known);
    const s = this.state(mint, now);
    if (s) return s;
    if (this.queue.length >= this.maxQueue) return { state: "busy" };
    this.queue.push(mint);
    if (!this.current) void this.run();
    return this.state(mint, now) ?? { state: "busy" };
  }

  /** Asks, then waits up to `ms` for the answer. */
  async ensure(mint: string, ms: number, known?: Known): Promise<AdoptState> {
    const first = this.request(mint, Date.now(), known);
    if (first.state !== "reading" || ms <= 0) return first;
    await Promise.race([new Promise<void>((r) => this.waiters.set(mint, [...(this.waiters.get(mint) ?? []), r])), sleep(ms)]);
    return this.state(mint) ?? { state: "busy" };
  }

  private async run(): Promise<void> {
    while (this.queue.length) {
      const mint = this.queue.shift()!;
      const startedAt = Date.now();
      this.current = { mint, startedAt, stage: "find", stageAt: startedAt, batchesLeft: 0 };
      try {
        const reason = await this.read(mint);
        if (reason) this.missed.set(mint, { at: Date.now(), reason });
        else this.took = Math.max(3, Math.min(60, Math.round((this.took + (Date.now() - startedAt) / 1000) / 2)));
        this.log(`adopt ${mint}: ${reason ?? "tracked"} in ${Math.round((Date.now() - startedAt) / 1000)} s`);
      } catch (e) {
        this.missed.set(mint, { at: Date.now(), reason: "the chain read failed" });
        this.log(`adopt ${mint}: failed ${(e as Error).message}`);
      }
      if (this.missed.size > 5_000) this.missed.clear();
      this.current = null;
      for (const w of this.waiters.get(mint) ?? []) w();
      this.waiters.delete(mint);
    }
  }

  /**
   * Reads one coin onto the tape as fast as a usable card allows: where it trades, its name and supply, its latest
   * trades in parallel batches. The opening (creator, launch time) and the older trades are read in the slow lane after.
   */
  private async read(mint: string): Promise<string | null> {
    let why: string | null = null;
    const w = await findPool(mint, this.rpc, this.fetchFn, (r) => (why = r));
    if (!w) return why ?? "no pool or curve we can read";
    this.stage("meta");
    // Its launch, oldest first, read beside the rest: it has to be on the tape before the latest trades are.
    const [meta, page, launch] = await Promise.all([
      readPoolMeta(mint, (m, p) => patient(() => this.rpc(m, p), this.backoffMs)),
      patient(() => this.rpc<Sig[]>("getSignaturesForAddress", [w.pool, { limit: Math.max(PAGE, this.backfillN) }]), this.backoffMs),
      this.history ? readLaunch(mint, w, this.history, { txs: this.launchTxs, page: this.launchPage, ms: this.launchMs, backoffMs: this.backoffMs, log: this.log }).catch(() => null) : Promise.resolve(null),
    ]);
    const createdAt = (w.listedAt ?? (Array.isArray(page) && page.length ? (page[page.length - 1]!.blockTime ?? 0) * 1000 : 0)) || Date.now();
    // Asked once here: a read that failed is not asked again for `missMs`.
    if (this.history) this.launchAsked.set(mint, { at: Date.now(), pending: false });
    // The card goes up now and the stream follows it from here; who opened it is looked up after, unless the launch read found it.
    const k = this.known.get(mint);
    this.known.delete(mint);
    const opened = launch ? { creator: launch.creator, createdAt: launch.createdAt } : k ? { creator: k.creator, createdAt: k.createdAt } : null;
    const name = launch?.name || k?.name;
    const symbol = launch?.symbol || k?.symbol;
    const adopted = this.tape.adoptToken({
      mint,
      kind: w.kind,
      ...(w.venue ? { venue: w.venue } : {}),
      ...(w.poolVenue ? { poolVenue: w.poolVenue } : {}),
      pool: w.pool,
      // Known from its launch read or the long memory: its creator and launch, no search.
      creator: opened?.creator ?? "",
      createdAt: opened?.createdAt ?? createdAt,
      ...(opened ? {} : { creatorPending: true }),
      ...(launch ? { createSlot: launch.createSlot, ...(launch.mintCreatedAt ? { mintCreatedAt: launch.mintCreatedAt } : {}), ...(launch.quote ? { quote: launch.quote } : {}), ...(launch.platform ? { platform: launch.platform } : {}), ...(launch.mayhem ? { mayhem: true } : {}), ...(launch.supply ? { supply: launch.supply } : {}) } : {}),
      ...(name ? { name } : {}),
      ...(symbol ? { symbol } : {}),
      ...meta,
    });
    if (!adopted) return null;
    const sigs = Array.isArray(page) ? page : null;
    if (launch) {
      const n = this.tape.backfill(mint, launch.trades);
      // Whole when the history ran out, or the read reached the oldest of the latest trades read back after it.
      const oldest = sigs?.length ? sigs[Math.min(sigs.length, this.backfillN) - 1]! : null;
      const whole = launch.done || (oldest !== null && (launch.sigs.has(oldest.signature) || (oldest.slot !== undefined && launch.lastSlot >= oldest.slot)));
      this.tape.noteLaunch(mint, { trades: n, to: launch.to, whole });
      this.log(`adopt ${mint}: launch read, ${n} trades over ${Math.round((launch.to - launch.createdAt) / 60_000)} min${whole ? ", whole" : ""}`);
    }
    // The latest trades, less any the launch read already applied.
    const fresh = sigs && launch ? sigs.filter((x) => !launch.sigs.has(x.signature)) : sigs;
    await this.readBack(mint, w, fresh ? fresh.slice(0, this.firstN) : null, w.dex ?? null, 0, true);
    if (fresh && fresh.length > this.firstN) this.later(() => this.readBack(mint, w, fresh.slice(this.firstN, this.backfillN), null, this.retries, false));
    if (!opened) this.later(() => this.findOpening(mint, w));
    return null;
  }

  /** Who opened the pool or launched the coin, and when: paged back in the slow lane, given up after `openingMs`. */
  private async findOpening(mint: string, w: Where): Promise<void> {
    const until = Date.now() + this.openingMs;
    // A PumpSwap pool opens at graduation: the launch itself is on pump.fun's curve. So does a LaunchLab or Meteora
    // coin's pool: the launch is on its curve, which for Meteora the migration (the pool's first transaction) names.
    let where = w.kind === "pumpswap" ? bondingCurveOf(mint) : (w.curve ?? w.pool);
    if (w.poolVenue && !w.curve) {
      const opened = (await this.walk(w.pool, until)).oldest;
      const tx = opened ? await patient(() => this.getTx(opened.signature), this.backoffMs) : null;
      const curve = tx ? migratedFrom(tx, mint) : null;
      if (!curve) {
        this.tape.fillOpening(mint, {});
        this.log(`adopt ${mint}: opening not found, the migration was not read`);
        return;
      }
      where = curve;
    }
    const opening: Pick<Where, "kind" | "venue"> = w.kind === "pumpswap" ? { kind: "curve" } : w.poolVenue ? { kind: "curve", venue: w.venue } : w;
    const curveWalk = await this.walk(where, until);
    let first = curveWalk.oldest;
    // A pool opened straight on PumpSwap has no pump.fun curve behind it: the pool's own first transaction is its
    // opening, and whoever signed it opened the coin's market.
    let fromPool = false;
    // Only when the curve has no transactions at all: a busy curve that ran past the page limit is still a pump.fun
    // launch, and its pool was opened by pump.fun's migration, not by the dev.
    if (!first && !curveWalk.newest.length && w.kind === "pumpswap" && where !== w.pool) {
      first = (await this.walk(w.pool, until)).oldest;
      fromPool = first !== null;
    }
    let found: Parameters<PumpTape["fillOpening"]>[1] = {};
    if (first) {
      const tx = await patient(() => this.getTx(first.signature), this.backoffMs);
      if (tx) {
        const ts = (tx.blockTime ?? first.blockTime ?? 0) * 1000;
        const made = eventsOf(opening, tx, ts).find((e) => e.kind === "create" && e.mint === mint);
        found = made?.kind === "create"
          ? { creator: made.creator, createdAt: made.ts || ts, ...(made.name ? { name: made.name } : {}), ...(made.symbol ? { symbol: made.symbol } : {}), ...(made.quote ? { quote: made.quote } : {}), ...(made.platform ? { platform: made.platform } : {}), ...(made.supply ? { supply: made.supply } : {}) }
          : { creator: tx.transaction.message.accountKeys[0] ?? "", ...(ts ? { createdAt: ts } : {}) };
      }
    }
    const born = Date.now() < until ? await firstSeen(mint, (m, p) => patient(() => this.rpc(m, p), this.backoffMs), 2) : null;
    this.tape.fillOpening(mint, { ...found, ...(born ? { mintCreatedAt: born.at } : {}) });
    this.log(`adopt ${mint}: opening ${found.creator ? `by ${found.creator}${fromPool ? " (pool opened on PumpSwap, no curve)" : ""}` : "not found"}`);
  }

  /** An account's signatures, newest first, in pages of 250: the first page is its recent trades, the last its opening. */
  private async walk(address: string, until = Infinity): Promise<{ newest: Sig[]; oldest: Sig | null }> {
    let newest: Sig[] = [];
    let oldest: Sig | null = null;
    let before: string | undefined;
    for (let i = 0; i < this.pages && Date.now() < until; i++) {
      if (i) await sleep(this.gapMs);
      const page = await patient(() => this.rpc<Sig[]>("getSignaturesForAddress", [address, { limit: 1000, ...(before ? { before } : {}) }]), this.backoffMs);
      if (!Array.isArray(page) || !page.length) break;
      if (!i) newest = page;
      if (page.length < 1000) {
        oldest = page[page.length - 1]!;
        break;
      }
      before = page[page.length - 1]!.signature;
    }
    return { newest, oldest };
  }

  private getTx(sig: string): Promise<Tx | null> {
    return this.rpc<Tx>("getTransaction", [sig, { encoding: "json", maxSupportedTransactionVersion: 1, commitment: "confirmed" }]);
  }

  /**
   * The latest trades read back onto the tape. When the signatures or none of the transactions can be read, the coin
   * is marked partial with DexScreener's numbers, and the read is tried again in the background, a few times.
   */
  private async readBack(mint: string, w: Where, page: Sig[] | null, dex: DexRead | null, attempt: number, front = false): Promise<void> {
    page ??= await patient(() => this.rpc<Sig[]>("getSignaturesForAddress", [w.pool, { limit: this.firstN }]), this.backoffMs);
    const wanted = Array.isArray(page) ? page.filter((x) => !x.err).slice(0, this.backfillN) : null;
    const trades: Array<{ ev: PumpEvent; tx?: string; slot?: number }> = [];
    let read = 0;
    // Newest first, in parallel batches; each call still backs off on a refusal.
    for (let i = 0; wanted && i < wanted.length; i += this.batch) {
      if (front) this.stage("trades", Math.ceil((wanted.length - i) / this.batch));
      const part = wanted.slice(i, i + this.batch);
      const got = await Promise.all(part.map((s) => patient(() => this.getTx(s.signature), this.backoffMs, 3)));
      got.forEach((tx, k) => {
        if (!tx) return;
        read += 1;
        if (tx.meta?.err) return;
        const s = part[k]!;
        const ts = (tx.blockTime ?? s.blockTime ?? 0) * 1000;
        for (const ev of eventsOf(w, tx, ts)) if (isTrade(w, mint, ev)) trades.push({ ev, tx: s.signature, ...(tx.slot ?? s.slot ? { slot: tx.slot ?? s.slot } : {}) });
      });
    }
    const ok = wanted !== null && (wanted.length === 0 || read > 0);
    const n = ok ? this.tape.backfill(mint, trades) : 0;
    if (!ok && !dex) dex = await this.dexOf(mint, w.pool);
    this.tape.noteBackfill(mint, { ok, read: n, dex: ok ? null : dex });
    this.log(`adopt ${mint}: read back ${n} trades${ok ? "" : ", not read, partial"}`);
    if (!ok && attempt < this.retries && this.tape.has(mint)) {
      const timer = setTimeout(() => this.later(() => this.readBack(mint, w, null, null, attempt + 1)), this.retryMs);
      timer.unref?.();
    }
  }

  private async dexOf(mint: string, pool: string): Promise<DexRead | null> {
    try {
      const r = await this.fetchFn(`https://api.dexscreener.com/token-pairs/v1/solana/${mint}`, { signal: AbortSignal.timeout(6_000) });
      const pairs = r.ok ? ((await r.json()) as Pair[]) : [];
      const p = Array.isArray(pairs) ? pairs.find((x) => x.pairAddress === pool) : undefined;
      return p ? dexReadOf(p) : null;
    } catch {
      return null;
    }
  }
}

/** Meteora's curve account in the transaction that migrated this mint to DAMM v2: migration_damm_v2's first account. */
function migratedFrom(tx: Tx, mint: string): string | null {
  const MIGRATE = Buffer.from([156, 169, 230, 103, 53, 228, 80, 64]);
  const raw = fromRpc(tx, fromBase58);
  const ix = raw.ixs.find((i) => i.program === DBC_PROGRAM && i.data.subarray(0, 8).equals(MIGRATE) && i.accounts[13] === mint);
  return ix?.accounts[0] ?? null;
}

/** A late launch read (a coin adopted before launch reads): how long it may take, and when a failed one is asked again. */
const LATE_MS = 60_000;
const LATE_RETRY_MS = 2 * 60_000;

/** Signatures asked for the card's first page. */
const PAGE = 250;
type Stage = "find" | "meta" | "trades";
const STAGES: Stage[] = ["find", "meta", "trades"];
/** What each stage usually takes, in seconds; trades per batch. */
const STAGE_SEC: Record<Stage, number> = { find: 2, meta: 1.5, trades: 1.5 };

/** The node's one adopter, set on the node that reads the chain. */
export const adoption: { current: Adopter | null } = { current: null };
