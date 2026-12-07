import { createHmac, randomBytes, createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { readFileSync, renameSync, writeFileSync } from "node:fs";

/**
 * Radar webhooks: a holder registers an https URL and every radar signal is POSTed to it the moment it fires (the
 * minute-five candidate, the minute-20 confirmation and the minute-five crowd signal), signed so the receiver can trust it.
 *
 * Signing (Stripe style): header `x-zoo-signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>`.
 * The secret is shown once, at registration. Receivers should reject a t older than five minutes.
 *
 * Safety: https only, and the host must resolve to a public address (no loopback, private, link-local or metadata
 * ranges), checked again before every delivery; no redirects followed; 5 s timeout; a hook that fails 20 times in a row
 * is switched off. Holding is re-read at most every six hours per wallet; a wallet that sold below the line stops
 * receiving.
 */

export type HookEvent = "radar.candidate" | "radar.confirmed" | "radar.crowd" | "token.cto";
export const HOOK_EVENTS: HookEvent[] = ["radar.candidate", "radar.confirmed", "radar.crowd", "token.cto"];
const MAX_PER_WALLET = 2;
const FAIL_LIMIT = 20;
const HOLD_RECHECK_MS = 6 * 3_600_000;

export interface Hook {
  id: string;
  wallet: string;
  url: string;
  /** Stored as given: it signs; shown once to the owner. */
  secret: string;
  events: HookEvent[];
  createdAt: number;
  fails: number;
  off: boolean;
  lastOkAt: number | null;
  lastError: string | null;
}

/** A public unicast address (claims/safeFetch.ts: a BlockList, IPv4 forms wrapped in IPv6 included). */
import { publicAddress, safePost } from "./claims/safeFetch.ts";
export { publicAddress };

/** The URL is https on the default port and its host resolves only to public addresses. */
export async function safeUrl(raw: string, resolve: (h: string) => Promise<string[]> = async (h) => (await lookup(h, { all: true })).map((a) => a.address)): Promise<{ ok: true; url: URL } | { ok: false; why: string }> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, why: "not a URL" };
  }
  if (url.protocol !== "https:") return { ok: false, why: "https only" };
  if (url.username || url.password) return { ok: false, why: "no credentials in the URL" };
  if (url.port && url.port !== "443") return { ok: false, why: "port 443 only" };
  if (raw.length > 512) return { ok: false, why: "URL too long" };
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const ips = isIP(host) ? [host] : await resolve(host).catch(() => []);
  // One answer for both, so the reply never says which internal names exist.
  if (!ips.length || !ips.every(publicAddress)) return { ok: false, why: "the host must resolve to public addresses only" };
  return { ok: true, url };
}

export function sign(secret: string, body: string, t: number): string {
  return `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${body}`).digest("hex")}`;
}

/** How a hook is called: fetch-shaped, so tests pass a fake; north uses safePost (address pinned at connect, no redirects). */
export type Poster = (url: URL, init: { method: "POST"; headers: Record<string, string>; body: string; redirect?: "manual"; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number }>;
const pinned: Poster = (url, init) => safePost(url, { headers: init.headers, body: init.body });
/** A ping per hook at most this often: it is a request to a URL the caller chose. */
const PING_GAP_MS = 30_000;
/** Hooks called at once when a signal goes out, so one slow receiver does not hold up the others. */
const DELIVER_AT_ONCE = 8;

export class Webhooks {
  private hooks: Hook[] = [];
  private held = new Map<string, { ok: boolean; at: number }>();

  private readonly file: string | null;
  private readonly holds: (wallet: string) => Promise<boolean>;
  private readonly f: Poster;
  private pinged = new Map<string, number>();
  private readonly check: typeof safeUrl;

  constructor(file: string | null, holds: (wallet: string) => Promise<boolean>, f: Poster = pinned, check: typeof safeUrl = safeUrl) {
    this.file = file;
    this.holds = holds;
    this.f = f;
    this.check = check;
    if (file) {
      try {
        this.hooks = JSON.parse(readFileSync(file, "utf8")) as Hook[];
        // Hooks made before the crowd event (3 Dec) took every event there was: they get the new one too.
        for (const h of this.hooks) if (h.events.length === 2 && h.events.includes("radar.candidate") && h.events.includes("radar.confirmed")) h.events.push("radar.crowd");
        // And hooks that took every event before the takeover alert (7 Dec) get it too.
        for (const h of this.hooks) if (h.events.length === 3 && !h.events.includes("token.cto")) h.events.push("token.cto");
      } catch {
        this.hooks = [];
      }
    }
  }

  private save(): void {
    if (!this.file) return;
    // The file holds every hook's signing secret: readable by the node's user only.
    writeFileSync(`${this.file}.tmp`, JSON.stringify(this.hooks), { mode: 0o600 });
    renameSync(`${this.file}.tmp`, this.file);
  }

  list(wallet: string) {
    return this.hooks.filter((h) => h.wallet === wallet).map(({ secret: _s, ...h }) => h);
  }

  async add(wallet: string, rawUrl: string, events: HookEvent[] = HOOK_EVENTS): Promise<{ ok: true; hook: Omit<Hook, "secret">; secret: string } | { ok: false; why: string }> {
    const mine = this.hooks.filter((h) => h.wallet === wallet);
    if (mine.length >= MAX_PER_WALLET) return { ok: false, why: `at most ${MAX_PER_WALLET} webhooks per wallet: remove one first` };
    const u = await this.check(rawUrl);
    if (!u.ok) return u;
    // Counted again after the lookup: adds sent together all saw the same count before it.
    const now = this.hooks.filter((h) => h.wallet === wallet);
    if (now.length >= MAX_PER_WALLET) return { ok: false, why: `at most ${MAX_PER_WALLET} webhooks per wallet: remove one first` };
    if (now.some((h) => h.url === u.url.href)) return { ok: false, why: "this URL is already registered" };
    const evs = (Array.isArray(events) ? events : []).filter((e) => HOOK_EVENTS.includes(e));
    const hook: Hook = {
      id: createHash("sha256").update(`${wallet}${u.url.href}${Date.now()}${randomBytes(8).toString("hex")}`).digest("hex").slice(0, 16),
      wallet,
      url: u.url.href,
      secret: `whsec_${randomBytes(24).toString("base64url")}`,
      events: evs.length ? evs : HOOK_EVENTS,
      createdAt: Date.now(),
      fails: 0,
      off: false,
      lastOkAt: null,
      lastError: null,
    };
    this.hooks.push(hook);
    this.save();
    const { secret, ...rest } = hook;
    return { ok: true, hook: rest, secret };
  }

  remove(wallet: string, id: string): boolean {
    const before = this.hooks.length;
    this.hooks = this.hooks.filter((h) => !(h.wallet === wallet && h.id === id));
    if (this.hooks.length !== before) this.save();
    return this.hooks.length !== before;
  }

  private async stillHolds(wallet: string): Promise<boolean> {
    const c = this.held.get(wallet);
    if (c && Date.now() - c.at < HOLD_RECHECK_MS) return c.ok;
    // A failed read is not renewed: after two lifetimes without a good read the wallet stops getting signals.
    let failed = false;
    const ok = await this.holds(wallet).catch(() => ((failed = true), !!c && c.ok && Date.now() - c.at < 2 * HOLD_RECHECK_MS));
    if (!failed) this.held.set(wallet, { ok, at: Date.now() });
    return ok;
  }

  /** Sends one event to one hook: true when the receiver answered 2xx. A failure is recorded on the hook. */
  async send(hook: Hook, event: HookEvent | "ping", data: unknown): Promise<{ ok: boolean; status: number | null; error?: string }> {
    const body = JSON.stringify({ id: randomBytes(8).toString("hex"), type: event, createdAt: new Date().toISOString(), data });
    const t = Math.floor(Date.now() / 1000);
    const u = await this.check(hook.url);
    let res: { ok: boolean; status: number | null; error?: string };
    if (!u.ok) res = { ok: false, status: null, error: u.why };
    else {
      const r = await this.f(u.url, { method: "POST", redirect: "manual", headers: { "content-type": "application/json", "user-agent": "zooai-webhooks/1", "x-zoo-event": event, "x-zoo-signature": sign(hook.secret, body, t) }, body, signal: AbortSignal.timeout(5_000) }).catch((e: Error) => e);
      // Only the status is kept: the receiver's body and our transport errors never go back to the caller verbatim.
      res = r instanceof Error ? { ok: false, status: null, error: "no answer" } : { ok: r.ok, status: r.status, ...(r.ok ? {} : { error: `answered ${r.status}` }) };
    }
    if (res.ok) {
      hook.fails = 0;
      hook.lastOkAt = Date.now();
      hook.lastError = null;
    } else {
      hook.fails++;
      hook.lastError = res.error ?? "failed";
      if (hook.fails >= FAIL_LIMIT) hook.off = true;
    }
    this.save();
    return res;
  }

  /** Every live hook subscribed to this event, whose owner still holds: one try, then one retry after 30 s. */
  async deliver(event: HookEvent, data: unknown): Promise<number> {
    let sent = 0;
    const due = this.hooks.filter((h) => !h.off && h.events.includes(event));
    for (let i = 0; i < due.length; i += DELIVER_AT_ONCE) {
      await Promise.all(
        due.slice(i, i + DELIVER_AT_ONCE).map(async (hook) => {
          if (!(await this.stillHolds(hook.wallet))) return;
          const r = await this.send(hook, event, data);
          if (r.ok) sent++;
          else setTimeout(() => void this.send(hook, event, data), 30_000).unref();
        }),
      );
    }
    return sent;
  }

  /** A sample event to the owner's hook, for setting up a receiver. */
  async ping(wallet: string, id: string) {
    const hook = this.hooks.find((h) => h.wallet === wallet && h.id === id);
    if (!hook) return null;
    const last = this.pinged.get(id) ?? 0;
    if (Date.now() - last < PING_GAP_MS) return { ok: false, status: null, error: `one test every ${PING_GAP_MS / 1000} s` };
    this.pinged.set(id, Date.now());
    hook.off = false;
    return this.send(hook, "ping", { hello: "a test from zooaiagency.com: radar signals arrive with this signature" });
  }
}

/**
 * What a receiver gets for a radar signal: the signal, and (since 6 Dec) the x-ray's main lines at that moment, the
 * feed board it sits on, the verdict, the odds above its cap and the facts a bot filters on (live-odds.ts signalCard).
 */
export function signalPayload(s: { mint: string; symbol: string; stage?: string; capAtSignal: number; tier?: string | null; reasons?: string[]; organic?: { tag: string; lines: string[] } }, solUsd: number | null, card: Record<string, unknown> | null = null) {
  return {
    mint: s.mint,
    symbol: s.symbol,
    stage: s.stage ?? "candidate",
    capSol: s.capAtSignal,
    capUsd: solUsd ? Math.round(s.capAtSignal * solUsd) : null,
    tier: s.tier ?? null,
    reasons: s.reasons ?? [],
    label: s.organic ? { tag: s.organic.tag, lines: s.organic.lines.slice(0, 4) } : null,
    ...(card ?? {}),
    xray: `https://zooaiagency.com/xray?mint=${s.mint}`,
    note: "A signal is a watchlist entry, not advice to buy: most launches fall.",
  };
}

/** What a receiver gets for a crowd signal (crowd.ts). */
export function crowdPayload(s: { mint: string; symbol: string; capAtSignal: number; crowd: { early: number; experienced: number; losers: number } }, solUsd: number | null) {
  return {
    mint: s.mint,
    symbol: s.symbol,
    stage: "crowd",
    capSol: s.capAtSignal,
    capUsd: solUsd ? Math.round(s.capAtSignal * solUsd) : null,
    crowd: s.crowd,
    reasons: [`${s.crowd.losers} of ${s.crowd.experienced} seasoned early buyers are active retail traders, not farm wallets`],
    xray: `https://zooaiagency.com/xray?mint=${s.mint}`,
    note: "A signal is a watchlist entry, not advice to buy: most launches fall.",
  };
}

/** A community takeover after the dev sold out (chain/cto.ts), for a holder's hook. */
export function ctoPayload(e: { mint: string; symbol: string | null; claimedAt: number | null; devSoldPct: number | null; devExitAt: number | null; createdAt: number | null; line: string }) {
  return {
    mint: e.mint,
    symbol: e.symbol,
    stage: "cto",
    claimedAt: e.claimedAt,
    devSoldPct: e.devSoldPct,
    devExitAt: e.devExitAt,
    createdAt: e.createdAt,
    reasons: [e.line],
    xray: `https://zooaiagency.com/xray?mint=${e.mint}`,
    note: "A takeover is a label, not advice to buy: many still die, and a dev can stage one from a side wallet.",
  };
}
