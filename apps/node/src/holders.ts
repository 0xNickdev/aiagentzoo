import type { StateStore } from "@aiagentzoo/sdk";
import { HUMANS } from "./contest/exam.ts";
import { programAddress } from "./chain/poolMeta.ts";
import { fromBase58 } from "./chain/pumpParse.ts";
/**
 * Holder perks: a wallet holding enough $ZOOAGENCY gets more of the zoo (higher x-ray limits, alerts first, the humans'
 * contest). No contract, no staking: the balance is read from Solana and cached for a few minutes.
 */

export const TOKEN_MINT = process.env.ZOO_TOKEN_MINT ?? "2dZn4npTgAexBYquT3UqQXGiBdZf4F9tDTw419jEoS6B";
/** Its PumpSwap pool, followed by north for the buy bot. */
export const TOKEN_POOL = process.env.ZOO_TOKEN_POOL ?? "CpZyjihejMJ8i6xRFL6Znmpt4HdgGirMvQh5QqdgJZ2v";
/** Whole tokens a wallet must hold to count as a holder. */
export const HOLDER_MIN = Number(process.env.ZOO_HOLDER_MIN ?? 500_000);
/** The humans' game asks for more than the other holder perks (owner's rule, 7 Dec): a million, held all week. */
export const GAME_HOLD_MIN = Number(process.env.ZOO_GAME_HOLD_MIN ?? 1_000_000);
const RPC = process.env.SOLANA_RPC_URL ?? "https://api.mainnet-beta.solana.com";
const PUBLIC_RPC = "https://api.mainnet-beta.solana.com";
const CACHE_MS = 10 * 60_000;

/**
 * One read of the chain. When our own RPC refuses (a key out of its month, a timeout) the public one is asked:
 * these reads are few, and a post without its market cap or a holder taken for a stranger is worse than a slow answer.
 */
export async function rpcRead<T>(method: string, params: unknown[], fetchFn: typeof fetch = fetch): Promise<T | null> {
  for (const url of RPC === PUBLIC_RPC ? [RPC] : [RPC, PUBLIC_RPC]) {
    try {
      const r = await fetchFn(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(8_000) });
      const body = (await r.json()) as { result?: T };
      if (body.result !== undefined && body.result !== null) return body.result;
    } catch {
      /* the next one */
    }
  }
  return null;
}

const cache = new Map<string, { at: number; balance: number }>();

/** Whole $ZOOAGENCY tokens in a wallet, or null when the chain could not be read. */
export async function balanceOf(owner: string, fetchFn: typeof fetch = fetch, now = Date.now(), fresh = false): Promise<number | null> {
  const hit = cache.get(owner);
  if (hit && !fresh && now - hit.at < CACHE_MS) return hit.balance;
  try {
    const result = await rpcRead<{ value?: Array<{ account: { data: { parsed: { info: { tokenAmount: { uiAmount: number | null } } } } } }> }>("getTokenAccountsByOwner", [owner, { mint: TOKEN_MINT }, { encoding: "jsonParsed" }], fetchFn);
    if (!result) return null;
    const balance = (result.value ?? []).reduce((n, a) => n + (a.account.data.parsed.info.tokenAmount.uiAmount ?? 0), 0);
    cache.set(owner, { at: now, balance });
    if (cache.size > 20_000) for (const [k, v] of cache) if (now - v.at > CACHE_MS) cache.delete(k);
    return balance;
  } catch {
    return null;
  }
}

export async function isHolder(owner: string, fetchFn: typeof fetch = fetch): Promise<boolean> {
  return ((await balanceOf(owner, fetchFn)) ?? 0) >= HOLDER_MIN;
}

/**
 * The holder snapshot behind the humans' contest. Answers are accepted from a wallet that holds at the moment it
 * answers; this reads each answering wallet's balance again when the night is graded and keeps it. One bag cannot
 * sit in two wallets at once, and a bag sold right after answering is not there the next morning, so the night does
 * not count for that wallet. Idempotent: a wallet already read is not read again when the re-check arrives in batches.
 */
export async function snapshotHolding(store: StateStore, night: string, balance: (wallet: string) => Promise<number | null> = (w) => balanceOf(w, fetch, Date.now(), true)): Promise<{ checked: number; under: number }> {
  const answers = (await store.get<Record<string, unknown>>(HUMANS.answers(night))) ?? {};
  const held = (await store.get<Record<string, number>>(HUMANS.held(night))) ?? {};
  let checked = 0;
  for (const wallet of Object.keys(answers)) {
    if (wallet in held) continue;
    const b = await balance(wallet);
    // A read that failed stays unknown: the wallet is not punished for our RPC.
    if (b === null) continue;
    held[wallet] = b;
    checked++;
  }
  if (checked) await store.set(HUMANS.held(night), held);
  return { checked, under: Object.values(held).filter((b) => b < GAME_HOLD_MIN).length };
}

const TOKEN_PROGRAMS = ["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"];
const ATA_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
/** The wallet's associated token accounts for the token (classic and Token-2022): the same address after a close and reopen. */
export const ataOf = (owner: string, mint = TOKEN_MINT) => TOKEN_PROGRAMS.map((p) => programAddress([Buffer.from(fromBase58(owner)), Buffer.from(fromBase58(p)), Buffer.from(fromBase58(mint))], ATA_PROGRAM));

type Rpc = <T>(method: string, params: unknown[]) => Promise<T | null>;
interface TxBal {
  accountIndex: number;
  mint: string;
  uiTokenAmount: { uiAmount: number | null };
}
interface ParsedTx {
  slot: number;
  blockTime: number | null;
  meta: { err: unknown; preTokenBalances?: TxBal[]; postTokenBalances?: TxBal[] } | null;
  transaction: { message: { accountKeys: Array<string | { pubkey: string }> } };
}

/**
 * The lowest $ZOOAGENCY balance a wallet held at any moment between `since` and `until` (ms), read from the history of
 * its token accounts: each transaction's balance before and after. Null when the chain could not be read, so nobody is
 * put out for our RPC. A wallet with no transaction in the window held its balance now all along.
 */
export async function minBalanceBetween(owner: string, since: number, until: number, rpc: Rpc = (m, p) => rpcRead(m, p)): Promise<number | null> {
  let atas: string[];
  try {
    atas = ataOf(owner);
  } catch {
    return null;
  }
  const listed = await rpc<{ value?: Array<{ pubkey: string; account: { data: { parsed: { info: { tokenAmount: { uiAmount: number | null } } } } } }> }>("getTokenAccountsByOwner", [owner, { mint: TOKEN_MINT }, { encoding: "jsonParsed" }]);
  if (!listed) return null;
  const now = new Map<string, number>();
  for (const a of listed.value ?? []) now.set(a.pubkey, a.account.data.parsed.info.tokenAmount.uiAmount ?? 0);
  const accounts = [...new Set([...now.keys(), ...atas])];
  // Each account's changes since the window opened, oldest first.
  const events: Array<{ acc: string; t: number; slot: number; pre: number; post: number }> = [];
  for (const acc of accounts) {
    let before: string | undefined;
    for (let page = 0; page < 10; page++) {
      const sigs = await rpc<Array<{ signature: string; blockTime: number | null; err: unknown }>>("getSignaturesForAddress", [acc, { limit: 100, ...(before ? { before } : {}) }]);
      if (!sigs) return null;
      let older = false;
      for (const s of sigs) {
        const t = (s.blockTime ?? 0) * 1000;
        if (t < since) {
          older = true;
          break;
        }
        // Changes after the window are read too: the first one's balance before it is the balance at the window's end.
        if (s.err) continue;
        const tx = await rpc<ParsedTx>("getTransaction", [s.signature, { encoding: "jsonParsed", maxSupportedTransactionVersion: 0 }]);
        if (!tx) return null;
        if (tx.meta?.err) continue;
        const idx = tx.transaction.message.accountKeys.findIndex((k) => (typeof k === "string" ? k : k.pubkey) === acc);
        const find = (xs?: TxBal[]) => xs?.find((b) => b.accountIndex === idx && b.mint === TOKEN_MINT)?.uiTokenAmount.uiAmount ?? 0;
        events.push({ acc, t, slot: tx.slot, pre: find(tx.meta?.preTokenBalances), post: find(tx.meta?.postTokenBalances) });
      }
      if (older || sigs.length < 100) break;
      before = sigs[sigs.length - 1]!.signature;
    }
  }
  events.sort((a, b) => a.slot - b.slot);
  // Start from each account's balance before its first change in the window, or its balance now when it never changed.
  const bal = new Map<string, number>();
  for (const acc of accounts) {
    const first = events.find((e) => e.acc === acc);
    bal.set(acc, first ? first.pre : (now.get(acc) ?? 0));
  }
  const sum = () => [...bal.values()].reduce((a, b) => a + b, 0);
  let min = sum();
  for (const e of events) {
    if (e.t > until) break;
    bal.set(e.acc, e.post);
    min = Math.min(min, sum());
  }
  return min;
}

/** Per week: when each wallet first answered, how far its holding has been read, the lowest balance seen, and when it fell under. */
export interface HoldWatch {
  since: number;
  checkedTo: number;
  min: number | null;
  outAt?: number;
}
export const HOLD_WATCH = (week: string) => `humans:hold:${week}`;

/**
 * Hold through the week (owner's rule, 7 Dec): from a wallet's first answer of the week to the week's end, its balance
 * never goes under the minimum. Trading the bag down between nights and buying back before the next one puts the
 * wallet out of that week. Read incrementally: each pass reads only what happened since the last one.
 */
export async function watchHolding(store: StateStore, week: string, weekEnd: number, now = Date.now(), minBetween: (w: string, a: number, b: number) => Promise<number | null> = minBalanceBetween): Promise<{ checked: number; out: number }> {
  const all = (await store.get<Record<string, HoldWatch>>(HOLD_WATCH(week))) ?? {};
  const until = Math.min(now, weekEnd);
  let checked = 0;
  for (const [wallet, w] of Object.entries(all)) {
    if (w.outAt || w.checkedTo >= until) continue;
    const m = await minBetween(wallet, w.checkedTo, until);
    if (m === null) continue;
    w.min = w.min === null ? m : Math.min(w.min, m);
    w.checkedTo = until;
    if (w.min < GAME_HOLD_MIN) w.outAt = until;
    checked++;
  }
  if (checked) await store.set(HOLD_WATCH(week), all);
  return { checked, out: Object.values(all).filter((w) => w.outAt).length };
}
