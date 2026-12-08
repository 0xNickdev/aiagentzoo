import { exchangeOf, launcherOf } from "./exchanges.ts";
/**
 * Who paid for a launch bundle. Wallets that bought in the launch block look like strangers; if several of them got
 * their SOL from the same wallet shortly before, they are one person. For each bundle wallet we read its earliest
 * recent transactions and take the account that sent it SOL. Needs an RPC with room to breathe: Shyft's, through
 * SHYFT_API_KEY, or any SOLANA_RPC_URL.
 */

// Reading a wallet's past needs an RPC that keeps every signature: Helius when its key is set (Shyft's lists come back short).
export const HISTORY_RPC = process.env.HELIUS_API_KEY
  ? `https://mainnet.helius-rpc.com/?api-key=${process.env.HELIUS_API_KEY}`
  : (process.env.SOLANA_RPC_URL ?? (process.env.SHYFT_API_KEY ? `https://rpc.shyft.to?api_key=${process.env.SHYFT_API_KEY}` : ""));
const RPC = HISTORY_RPC;
const CACHE_MS = 10 * 60_000;

export interface FundingReport {
  checked: number;
  /** Funders that paid two or more of the bundle wallets, biggest group first. */
  groups: Array<{ funder: string; wallets: string[] }>;
  /** Bundle wallets traced back to some shared funder. */
  linked: number;
}

const cache = new Map<string, { at: number; report: FundingReport }>();

export const fundersEnabled = () => Boolean(RPC);

export async function rpc<T>(method: string, params: unknown[], fetchFn: typeof fetch): Promise<T | null> {
  try {
    const r = await fetchFn(RPC, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      signal: AbortSignal.timeout(8_000),
    });
    const body = (await r.json()) as { result?: T };
    return body.result ?? null;
  } catch {
    return null;
  }
}

type Ix = { program?: string; parsed?: { type?: string; info?: { source?: string; destination?: string; lamports?: number } } };
type Key = string | { pubkey: string; signer?: boolean };
interface ParsedTx {
  transaction: { message: { accountKeys?: Key[]; instructions: Ix[] } };
  meta?: { err?: unknown; preBalances?: number[]; postBalances?: number[]; innerInstructions?: Array<{ instructions: Ix[] }>; preTokenBalances?: TokenBalance[]; postTokenBalances?: TokenBalance[] };
}
type TokenBalance = { accountIndex: number; mint: string; owner?: string; uiTokenAmount: { amount: string } };
/** Money sent as a token instead of SOL, and the least of it that counts as funding: wrapped SOL 0.01, USDC and USDT $1. */
const MONEY: Record<string, bigint> = {
  So11111111111111111111111111111111111111112: 10_000_000n,
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: 1_000_000n,
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: 1_000_000n,
};

/**
 * One pace for every funding read on this node: the history RPC refuses bursts (429), and a refused read is a buyer
 * left untraced. Calls start at most FUNDING_RPS a second, FUNDING_PARALLEL at once.
 */
/** A queue of reads on one RPC key, paced to what the key allows. */
export interface Lane {
  url: string;
  rps: number;
  parallel: number;
  nextStart: number;
  running: number;
  waiting: Array<() => void>;
}
const lane = (url: string, rps: number, parallel: number): Lane => ({ url, rps, parallel, nextStart: 0, running: 0, waiting: [] });
/** The background tracers' lane. */
const BACKGROUND = lane(RPC, Number(process.env.FUNDING_RPS) || 8, Number(process.env.FUNDING_PARALLEL) || 4);
/**
 * What a person waits on (the x-ray's money trail of the biggest buyers): its own key when XRAY_RPC_URL is set, so it
 * never queues behind the background tracers.
 */
export const XRAY_LANE: Lane = process.env.XRAY_RPC_URL ? lane(process.env.XRAY_RPC_URL, Number(process.env.XRAY_RPS) || 20, Number(process.env.XRAY_PARALLEL) || 8) : BACKGROUND;
async function paced<T>(q: Lane, fn: () => Promise<T>): Promise<T> {
  if (q.running >= q.parallel) await new Promise<void>((r) => q.waiting.push(r));
  q.running += 1;
  try {
    const now = Date.now();
    const at = Math.max(now, q.nextStart);
    q.nextStart = at + 1000 / q.rps;
    if (at > now) await new Promise((r) => setTimeout(r, at - now));
    return await fn();
  } finally {
    q.running -= 1;
    q.waiting.shift()?.();
  }
}

/** An RPC call that tells a failure (rate limit, timeout) apart from an empty answer. */
async function call<T>(method: string, params: unknown[], fetchFn: typeof fetch, q: Lane = BACKGROUND): Promise<{ ok: true; result: T | null } | { ok: false; err: string }> {
  let err = "";
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const r = await paced(q, () => fetchFn(q.url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(8_000) }));
      if (r.status === 429 || r.status >= 500) throw new Error(`http ${r.status}`);
      const body = (await r.json()) as { result?: T; error?: { code?: number; message?: string } };
      // Method not found or bad params is an answer; anything else (a rate limit inside a 200) is worth asking again.
      if (body.error && body.error.code !== -32602 && body.error.code !== -32601) throw new Error(`code ${body.error.code} ${(body.error.message ?? "").slice(0, 60)}`);
      if (body.error) return { ok: true, result: null };
      return { ok: true, result: body.result ?? null };
    } catch (e) {
      err = `${method}: ${(e as Error).message.slice(0, 80)}`;
      // A refused burst clears in a second or two.
      await new Promise((r) => setTimeout(r, 1_000 * 2 ** attempt));
    }
  }
  return { ok: false, err };
}

const MIN_FUNDING = 10_000_000;
/** Who sent SOL into `wallet` in this transaction: a plain transfer, or failing that, whoever paid when its balance rose. */
export function fundingIn(tx: ParsedTx | null, wallet: string): string | null {
  if (!tx || tx.meta?.err) return null;
  const all = [...tx.transaction.message.instructions, ...(tx.meta?.innerInstructions ?? []).flatMap((i) => i.instructions)];
  const transfer = all.find((i) => i.program === "system" && i.parsed?.type === "transfer" && i.parsed.info?.destination === wallet && (i.parsed.info.lamports ?? 0) >= MIN_FUNDING);
  if (transfer?.parsed?.info?.source) return transfer.parsed.info.source;
  // Money routed through a program (a distributor, a multisend): the wallet's balance rose and it did not sign.
  const keys = (tx.transaction.message.accountKeys ?? []).map((k) => (typeof k === "string" ? { pubkey: k, signer: false } : { pubkey: k.pubkey, signer: !!k.signer }));
  const i = keys.findIndex((k) => k.pubkey === wallet);
  // Paid in USDC, USDT or wrapped SOL: the wallet's token account rose and it did not sign.
  if (i < 0 || !keys[i]!.signer) {
    const pre0 = tx.meta?.preTokenBalances ?? [];
    const post0 = tx.meta?.postTokenBalances ?? [];
    const amt = (l: TokenBalance[], idx: number) => BigInt(l.find((x) => x.accountIndex === idx)?.uiTokenAmount.amount ?? "0");
    for (const p of post0) {
      const min = MONEY[p.mint];
      if (!min || p.owner !== wallet || BigInt(p.uiTokenAmount.amount) - amt(pre0, p.accountIndex) < min) continue;
      let from: string | null = null;
      let fell = 0n;
      for (const q of pre0) {
        if (q.mint !== p.mint || !q.owner || q.owner === wallet) continue;
        const d = BigInt(q.uiTokenAmount.amount) - amt(post0, q.accountIndex);
        if (d > fell) (fell = d), (from = q.owner);
      }
      // The sender when it signed; through a pool or a program, whoever signed and paid.
      const signers = keys.filter((k) => k.signer && k.pubkey !== wallet).map((k) => k.pubkey);
      const by = from && signers.includes(from) ? from : (signers[0] ?? from);
      if (by) return by;
    }
  }
  const pre = tx.meta?.preBalances;
  const post = tx.meta?.postBalances;
  if (i < 0 || !pre || !post || keys[i]!.signer || (post[i] ?? 0) - (pre[i] ?? 0) < MIN_FUNDING) return null;
  // The signer whose balance fell the most paid for it.
  let payer: string | null = null;
  let fell = 0;
  keys.forEach((k, j) => {
    const d = (pre[j] ?? 0) - (post[j] ?? 0);
    if (k.signer && k.pubkey !== wallet && d > fell) (payer = k.pubkey), (fell = d);
  });
  return payer;
}

export type FunderRead = { funder: string | null; why: "found" | "none" | "rpc" | "long"; err?: string; /** The wallet's first transaction (ms), when its history start was read. */ firstAt?: number };
/**
 * The wallet that first sent SOL into `wallet`, and why not when there is none: "none" is an answer (the history holds
 * no funding), "rpc" is a failed read worth asking again, "long" a history too deep to page back to its start.
 */
type Sig = { signature: string; blockTime?: number | null; err?: unknown };
/** Short histories read whole while finding a funder, oldest first: the top-up before a buy is read from them, not asked again. */
const whole = new Map<string, Sig[]>();
const keepWhole = (wallet: string, list: Sig[]) => {
  if (!list.every((x) => typeof x.blockTime === "number")) return;
  whole.set(wallet, list);
  if (whole.size > 20_000) whole.delete(whole.keys().next().value!);
};
/** Transactions do not change once confirmed: each is read once, by the funder read and the top-up read alike. */
const txs = new Map<string, ParsedTx>();
async function readTx(signature: string, fetchFn: typeof fetch, q: Lane = BACKGROUND): Promise<{ ok: true; result: ParsedTx | null } | { ok: false; err: string }> {
  const hit = txs.get(signature);
  if (hit) return { ok: true, result: hit };
  const r = await call<ParsedTx>("getTransaction", [signature, { encoding: "jsonParsed", maxSupportedTransactionVersion: 1 }], fetchFn, q);
  if (r.ok && r.result) {
    txs.set(signature, r.result);
    if (txs.size > 20_000) txs.delete(txs.keys().next().value!);
  }
  return r;
}

export async function readFunder(wallet: string, fetchFn: typeof fetch, q: Lane = BACKGROUND): Promise<FunderRead> {
  // The funding is the wallet's first transfer in, so read back to the very start of its history:
  // a serial launcher's latest pages are all launches, its funding sits under them.
  let sigs: Sig[] = [];
  // Helius answers oldest-first in one call; any other RPC falls back to paging back through the history.
  const first = await call<{ data?: Sig[] }>("getTransactionsForAddress", [wallet, { sortOrder: "asc", limit: 8, transactionDetails: "signatures" }], fetchFn, q);
  if (first.ok && first.result?.data?.length) {
    sigs = first.result.data;
    if (sigs.length < 8) keepWhole(wallet, sigs);
  }
  else {
    let before: string | undefined;
    let done = false;
    let pages = 0;
    for (let page = 0; page < 8; page++) {
      const got = await call<Sig[]>("getSignaturesForAddress", [wallet, { limit: 1000, ...(before ? { before } : {}) }], fetchFn, q);
      if (!got.ok) return { funder: null, why: "rpc", err: got.err };
      const list = got.result ?? [];
      if (!list.length) {
        done = true;
        break;
      }
      sigs = list;
      pages++;
      before = list[list.length - 1]!.signature;
      if (list.length < 1000) {
        done = true;
        break;
      }
    }
    if (!done) return { funder: null, why: "long" };
    // Newest first from this call: the start of the history is at the end.
    sigs = [...sigs].reverse();
    if (pages === 1) keepWhole(wallet, sigs);
  }
  if (!sigs.length) return { funder: null, why: "none" };
  // Oldest first here: its time is the wallet's age, free with the read.
  const firstAt = typeof sigs[0]!.blockTime === "number" ? sigs[0]!.blockTime * 1000 : undefined;
  const age = firstAt != null ? { firstAt } : {};
  // Oldest first: the funding is nearly always the first or second transaction, so those two are read before the rest.
  const get = (list: Sig[]) => Promise.all(list.map(({ signature }) => readTx(signature, fetchFn, q)));
  const txs = await get(sigs.slice(0, 2));
  if (!txs.some((t) => t.ok && fundingIn(t.result, wallet))) txs.push(...(await get(sigs.slice(2, 6))));
  let failed = "";
  for (const t of txs) {
    if (!t.ok) {
      failed ||= t.err;
      continue;
    }
    const from = fundingIn(t.result, wallet);
    if (from) return { funder: from, why: "found", ...age };
  }
  return failed ? { funder: null, why: "rpc", err: failed } : { funder: null, why: "none", ...age };
}

/**
 * Who topped `wallet` up just before it bought (at `at`, ms): the three transactions before the buy, nearest first. A
 * wallet first funded from an exchange can still be filled by one hand right before it buys.
 */
export async function readTopUp(wallet: string, at: number, fetchFn: typeof fetch, q: Lane = BACKGROUND): Promise<FunderRead> {
  const t = Math.floor(at / 1000);
  // Read whole already, and after the buy: the history up to the buy is all there.
  const known = whole.get(wallet);
  const fresh = known && (known[known.length - 1]?.blockTime ?? 0) >= t ? [...known].reverse() : null;
  let before: string | undefined;
  for (let page = 0; page < 2; page++) {
    const got = fresh ? ({ ok: true, result: fresh } as const) : await call<Sig[]>("getSignaturesForAddress", [wallet, { limit: 100, ...(before ? { before } : {}) }], fetchFn, q);
    if (!got.ok) return { funder: null, why: "rpc", err: got.err };
    const list = got.result ?? [];
    const prior = list.filter((x) => !x.err && x.blockTime != null && x.blockTime <= t);
    if (prior.length || list.length < 100 || fresh) {
      const near = await Promise.all(prior.slice(0, 3).map(({ signature }) => readTx(signature, fetchFn, q)));
      let failed = "";
      for (const x of near) {
        if (!x.ok) {
          failed ||= x.err;
          continue;
        }
        const from = fundingIn(x.result, wallet);
        if (from) return { funder: from, why: "found" };
      }
      return failed ? { funder: null, why: "rpc", err: failed } : { funder: null, why: "none" };
    }
    before = list[list.length - 1]!.signature;
  }
  return { funder: null, why: "long" };
}

/** The wallet that most recently sent SOL into `wallet` before it started trading, or null. */
export async function funderOf(wallet: string, fetchFn: typeof fetch): Promise<string | null> {
  return (await readFunder(wallet, fetchFn)).funder;
}

/** Traces who funded a bundle's wallets; null when no RPC is configured. */
export async function traceFunders(mint: string, wallets: string[], fetchFn: typeof fetch = fetch, now = Date.now()): Promise<FundingReport | null> {
  if (!RPC) return null;
  const hit = cache.get(mint);
  if (hit && now - hit.at < CACHE_MS) return hit.report;
  const sample = wallets.slice(0, 10);
  const funders = await Promise.all(sample.map((w) => funderOf(w, fetchFn)));
  const byFunder = new Map<string, string[]>();
  sample.forEach((w, i) => {
    const f = funders[i];
    if (f) byFunder.set(f, [...(byFunder.get(f) ?? []), w]);
  });
  // An exchange or a launcher pays everyone: wallets it funded are not a group.
  const groups = [...byFunder.entries()].filter(([f, ws]) => ws.length >= 2 && exchangeOf(f) == null && launcherOf(f) == null).map(([funder, ws]) => ({ funder, wallets: ws })).sort((a, b) => b.wallets.length - a.wallets.length);
  const report: FundingReport = { checked: sample.length, groups, linked: groups.reduce((n, g) => n + g.wallets.length, 0) };
  cache.set(mint, { at: now, report });
  if (cache.size > 2_000) for (const [k, v] of cache) if (now - v.at > CACHE_MS) cache.delete(k);
  return report;
}
