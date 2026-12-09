import { readFileSync, writeFileSync } from "node:fs";
import { solUsd } from "./price.ts";

/**
 * Pools that trade a coin against something other than SOL (USDC, WBTC, a tokenized stock): their trades are read in
 * SOL at the quote token's price now, so caps, odds and SOL amounts mean the same as on a SOL pair. Only pools the
 * x-ray adopted are followed this way: the stream sees every USDC pool on Meteora and Raydium, and the tape wants
 * only the coins someone asked about.
 */
export const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const USDT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
const STABLE = new Set([USDC, USDT]);

const followed = new Map<string, string>(); // pool -> quote mint
const usdOf = new Map<string, { usd: number; at: number }>();
const PRICE_MS = 60_000;
const STALE_MS = 15 * 60_000;
let timer: ReturnType<typeof setInterval> | null = null;

/** Follows a pool whose quote is `quote`: its trades become SOL trades from now on. */
export function followQuotePool(pool: string, quote: string, fetchFn: typeof fetch = fetch): void {
  const fresh = followed.get(pool) !== quote;
  followed.set(pool, quote);
  if (fresh) save();
  if (followed.size > 2_000) followed.delete(followed.keys().next().value!);
  if (!STABLE.has(quote) && !usdOf.has(quote)) void refresh(fetchFn);
  timer ??= setInterval(() => void refresh(fetchFn), PRICE_MS);
  timer.unref?.();
}

/** Follows the pool and waits for its quote's first price: true when its trades can be read in SOL. */
export async function ensureQuotePool(pool: string, quote: string, fetchFn: typeof fetch = fetch): Promise<boolean> {
  followQuotePool(pool, quote, fetchFn);
  if (!priceable(quote)) await refresh(fetchFn);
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

/** Whether a quote token can be priced at all: stables always, others once Jupiter has answered for them. */
export function priceable(quote: string): boolean {
  return STABLE.has(quote) || usdOf.has(quote);
}

/** Jupiter's USD prices for the quote tokens of the pools followed, at most every minute. */
export async function refresh(fetchFn: typeof fetch = fetch): Promise<void> {
  const ids = [...new Set(followed.values())].filter((q) => !STABLE.has(q));
  if (!ids.length) return;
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
    void refresh(fetchFn);
    timer ??= setInterval(() => void refresh(fetchFn), PRICE_MS);
    timer.unref?.();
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
