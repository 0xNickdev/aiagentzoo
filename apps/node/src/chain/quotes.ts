import { readFileSync, writeFileSync } from "node:fs";
import { solUsd, solUsdReady } from "./price.ts";

/**
 * Pools that trade a coin against something other than SOL (USDC, WBTC, a tokenized stock): their trades are read in
 * SOL at the quote token's price now, so caps, odds and SOL amounts mean the same as on a SOL pair. Only pools the
 * x-ray adopted are followed this way: the stream sees every USDC pool on Meteora and Raydium, and the tape wants
 * only the coins someone asked about.
 */
export const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const USDT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
/** World Liberty's dollar, the quote of many bonk.fun curves. */
export const USD1 = "USD1ttGY1N17NEEHLmELoaybftRBUSErhqYiQzvEmuB";
const STABLE = new Set([USDC, USDT, USD1]);

const followed = new Map<string, string>(); // pool -> quote mint
/** Quote tokens met on a launchpad's curve (a Meteora curve against WBTC, say), priced like a followed pool's. */
const curveQuotes = new Set<string>();
const usdOf = new Map<string, { usd: number; at: number }>();
const PRICE_MS = 60_000;
const STALE_MS = 15 * 60_000;
let timer: ReturnType<typeof setInterval> | null = null;
let asking = false;

function tick(fetchFn: typeof fetch): void {
  timer ??= setInterval(() => void refresh(fetchFn), PRICE_MS);
  timer.unref?.();
}

/** Follows a pool whose quote is `quote`: its trades become SOL trades from now on. */
export function followQuotePool(pool: string, quote: string, fetchFn: typeof fetch = fetch): void {
  const fresh = followed.get(pool) !== quote;
  followed.set(pool, quote);
  if (fresh) save();
  if (followed.size > 2_000) followed.delete(followed.keys().next().value!);
  // The SOL price is read lazily: asked now, so the first trades are not dropped for want of it.
  solUsd();
  if (!STABLE.has(quote) && !usdOf.has(quote)) void refresh(fetchFn);
  tick(fetchFn);
}

/** Follows the pool and waits for its quote's first price: true when its trades can be read in SOL. */
export async function ensureQuotePool(pool: string, quote: string, fetchFn: typeof fetch = fetch): Promise<boolean> {
  followQuotePool(pool, quote, fetchFn);
  if (!priceable(quote)) await refresh(fetchFn);
  // Its trades are read in SOL right after this: a node just started may not have asked for SOL's price yet.
  await solUsdReady();
  if (priceable(quote)) return true;
  followed.delete(pool);
  return false;
}

/** The quote mint of a followed pool, or null when the pool is not followed. */
export function quoteOfPool(pool: string): string | null {
  return followed.get(pool) ?? null;
}

/** SOL for one whole unit of the quote token now, or null when its price is not known (then the trade is not read). */
export function solPerQuote(quote: string, now = Date.now()): number | null {
  const sol = solUsd(now);
  if (!sol) return null;
  if (STABLE.has(quote)) return 1 / sol;
  const p = usdOf.get(quote);
  return p && now - p.at < STALE_MS ? p.usd / sol : null;
}

/** All followed pools with their quote, for the relay that reads the stream to read them the same way. */
export function quotePools(pools: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of pools) {
    const q = followed.get(p);
    if (q) out[p] = q;
  }
  return out;
}

/**
 * SOL for one unit of a launchpad curve's quote token (USDC, WBTC...): stables at once, others once Jupiter answered.
 * An unknown one is asked for now and priced every minute after; until then null and the trade is not read.
 */
export function solPerCurveQuote(quote: string, fetchFn: typeof fetch = fetch): number | null {
  const per = solPerQuote(quote);
  if (per !== null || STABLE.has(quote) || curveQuotes.has(quote)) return per;
  if (curveQuotes.size >= 500) curveQuotes.delete(curveQuotes.values().next().value!);
  curveQuotes.add(quote);
  if (!asking) void refresh(fetchFn);
  tick(fetchFn);
  return null;
}

/** Whether a quote token can be priced at all: stables always, others once Jupiter has answered for them. */
export function priceable(quote: string): boolean {
  return STABLE.has(quote) || usdOf.has(quote);
}

/** Jupiter's USD prices for the quote tokens of the pools followed, at most every minute. */
export async function refresh(fetchFn: typeof fetch = fetch): Promise<void> {
  const ids = [...new Set([...followed.values(), ...curveQuotes])].filter((q) => !STABLE.has(q));
  if (!ids.length) return;
  asking = true;
  try {
    const r = await fetchFn(`https://lite-api.jup.ag/price/v3?ids=${ids.slice(0, 50).join(",")}`, { signal: AbortSignal.timeout(6_000) });
    if (!r.ok) return;
    const body = (await r.json()) as Record<string, { usdPrice?: number } | null>;
    const now = Date.now();
    for (const id of ids) {
      const usd = body[id]?.usdPrice;
      if (typeof usd === "number" && usd > 0) usdOf.set(id, { usd, at: now });
    }
  } catch {
    /* the last prices stand until they go stale */
  } finally {
    asking = false;
  }
}

/**
 * The pools followed are kept in a file, so after a restart the coins the tape still holds go on being read: the
 * tape keeps the coin, this keeps how to read its pool.
 */
let file: string | null = null;
export function keepQuotePools(path: string, fetchFn: typeof fetch = fetch): void {
  file = path;
  try {
    const kept = JSON.parse(readFileSync(path, "utf8")) as Record<string, string>;
    for (const [pool, quote] of Object.entries(kept)) followed.set(pool, quote);
  } catch {
    /* none kept yet */
  }
  if (followed.size) {
    solUsd();
    void refresh(fetchFn);
    tick(fetchFn);
  }
}
function save(): void {
  if (!file) return;
  try {
    writeFileSync(file, JSON.stringify(Object.fromEntries(followed)));
  } catch {
    /* kept in memory until the next follow */
  }
}

/** For tests: a quote price set by hand. */
export function setQuoteUsd(quote: string, usd: number, at = Date.now()): void {
  usdOf.set(quote, { usd, at });
}
