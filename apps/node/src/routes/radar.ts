import type { IncomingMessage, ServerResponse } from "node:http";
import { type GuardianSession, verifyGuardian } from "../guardian.ts";
import { HOLDER_MIN, TOKEN_MINT } from "../holders.ts";
import { CONFIRM_DEV_SOLD, CONFIRM_UP, curveCap, FROZEN, PUBLIC_DELAY_MS, type Signal } from "../chain/radar.ts";
import { tape } from "../chain/pump.ts";
import { CROWD, type CrowdBook, type CrowdSignals } from "../chain/crowd.ts";
import type { CtoWatch } from "../chain/cto.ts";
import { solUsd } from "../chain/price.ts";
import { HOOK_EVENTS, type HookEvent, type Webhooks } from "../webhooks.ts";
import { clampInt, clientIp, fromPeer, json, readJson } from "./http.ts";
import type { LedgerReader } from "../chain/radar-ledger-reader.ts";
import type { RouteContext } from "./context.ts";

/** A performer ran this many times its minute-five cap. */
const PERFORMER_X = 2;

/** A signal as served, with where the coin stands now (the tape's cap; null once the tape has forgotten it). */
const withNow = ({ unverifiedGrad: _u, ...s }: Signal) => {
  const f = tape.facts(s.mint);
  const cap = f ? (f.graduated ? tape.capNow(s.mint) : curveCap(f.curveSol)) : null;
  const capNow = cap == null ? null : Math.round(cap * 10) / 10;
  // A graduated coin's pool emptied after the run: the low cap is real (the liquidity left), and the page says why.
  const drained = Boolean(f?.graduated && (f.drained || (f.poolSol != null && f.poolSol < 5)));
  return { ...s, capNow, xNow: capNow == null ? null : Math.round((capNow / Math.max(s.capAtSignal, 1e-9)) * 100) / 100, ...(drained ? { drained: true } : {}) };
};

/**
 * Who may see live signals: a sibling node (the bot on canyon), or a signed-in wallet holding the token.
 * The session comes in a POST body as everywhere else on the site, or for a GET as base64 JSON in `x-guardian`.
 */
async function access(req: IncomingMessage, guardian: GuardianSession | undefined, holds: (w: string) => Promise<boolean>): Promise<{ ok: true } | { ok: false; state: "sign-in" | "holders" }> {
  if (fromPeer(req)) return { ok: true };
  if (!guardian) return { ok: false, state: "sign-in" };
  const signed = verifyGuardian(guardian);
  if (!signed.ok) return { ok: false, state: "sign-in" };
  return (await holds(signed.address).catch(() => false)) ? { ok: true } : { ok: false, state: "holders" };
}

function guardianHeader(req: IncomingMessage): GuardianSession | undefined {
  const raw = req.headers["x-guardian"];
  if (typeof raw !== "string" || raw.length > 4096) return undefined;
  try {
    return JSON.parse(Buffer.from(raw, "base64").toString("utf8")) as GuardianSession;
  } catch {
    return undefined;
  }
}

/**
 * GET or POST /v1/radar: the runner radar's confirmed signals and their record (`?stage=early` adds the minute-five
 * candidates for holders). Holders see signals the moment they fire;
 * everyone else gets 403 with the same list held back an hour, so the page still shows what the radar said and
 * what came of it. `delay` (minutes) asks for an older cut; it can only add to the public hour, never take from it.
 */
let hooks: Webhooks | null = null;
let crowd: { signals: CrowdSignals; book: CrowdBook | null } | null = null;
export const setCrowd = (signals: CrowdSignals, book: CrowdBook | null) => {
  crowd = { signals, book };
};
let cto: CtoWatch | null = null;
export const setCto = (c: CtoWatch | null) => {
  cto = c;
};
export const setWebhooks = (h: Webhooks | null) => {
  hooks = h;
};

/**
 * POST /v1/radar/webhooks with a signed-in holder's session: { guardian, action: "list" | "add" | "remove" | "ping",
 * url?, events?, id? }. The secret that signs deliveries is returned once, on add.
 */
async function webhookRoute(ctx: RouteContext, req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  if (!hooks) return (json(res, 404, { error: "webhooks run on the north node" }), true);
  if (ctx.checkGate.take(clientIp(req)) > 0) return (json(res, 429, { error: "slow down" }), true);
  const body = (await readJson(req).catch(() => null)) as { guardian?: GuardianSession; action?: string; url?: string; events?: string[]; id?: string } | null;
  const signed = body?.guardian ? verifyGuardian(body.guardian) : null;
  if (!signed?.ok) return (json(res, 401, { error: "sign in with your wallet: send { guardian } as on the site" }), true);
  if (!(await ctx.holding.holds(signed.address).catch(() => false))) return (json(res, 403, { error: `webhooks are for holders of ${HOLDER_MIN.toLocaleString("en-US")} $ZOOAGENCY` }), true);
  const wallet = signed.address;
  switch (body?.action ?? "list") {
    case "list":
      return (json(res, 200, { hooks: hooks.list(wallet), events: HOOK_EVENTS }), true);
    case "add": {
      const r = await hooks.add(wallet, String(body?.url ?? ""), (body?.events ?? []) as HookEvent[]);
      return (json(res, r.ok ? 201 : 400, r.ok ? { hook: r.hook, secret: r.secret, note: "keep the secret: it signs every delivery (x-zoo-signature: t=...,v1=HMAC-SHA256(secret, t + '.' + body)) and is not shown again" } : { error: r.why }), true);
    }
    case "remove":
      return (json(res, hooks.remove(wallet, String(body?.id ?? "")) ? 200 : 404, {}), true);
    case "ping": {
      const r = await hooks.ping(wallet, String(body?.id ?? ""));
      return (json(res, r ? 200 : 404, r ?? { error: "no such webhook" }), true);
    }
    default:
      return (json(res, 400, { error: "action is list, add, remove or ping" }), true);
  }
}

let ledger: LedgerReader | null = null;
export const setLedger = (l: LedgerReader | null) => {
  ledger = l;
};

export async function radarRoutes(ctx: RouteContext, req: IncomingMessage, res: ServerResponse, url: URL, path: string): Promise<boolean> {
  if (path === "/v1/radar/webhooks" && req.method === "POST") return webhookRoute(ctx, req, res);
  // Every signal since the radar opened, one row each, losers and stopped coins included: public, an hour late.
  if (path === "/v1/radar/ledger" && req.method === "GET") {
    if (!ledger) return json(res, 404, { error: "this node does not run the radar; use the north node" });
    try {
      const body = await ledger.get();
      res.writeHead(200, { "content-type": "application/json", "cache-control": "public, max-age=300" });
      // The SOL price now, so the page can read caps in dollars (the worker has no price feed).
      res.end(`{"solUsd":${JSON.stringify(solUsd() ?? null)},${body.slice(1)}`);
      return true;
    } catch (error) {
      return json(res, 503, { error: `the ledger is being built, try again in a minute (${(error as Error).message})` });
    }
  }
  // The track record is history, not live signals: public, built hourly in the background worker.
  if (path === "/v1/radar/record" && req.method === "GET") {
    if (!ctx.radar) return json(res, 404, { error: "this node does not run the radar; use the north node" });
    const record = ctx.radarRecord?.() ?? null;
    if (!record) return json(res, 503, { error: "the record is still being built, try again in a minute" });
    res.setHeader("cache-control", "public, max-age=300");
    return json(res, 200, { ...record, solUsd: solUsd() });
  }
  // Performers: the radar's minute-five picks of the last hours that ran 2x or more from their minute-five cap, with the
  // share of all picks that did, so the list is never read as the whole record. Public: picks an hour old or more.
  if (path === "/v1/radar/performers" && req.method === "GET") {
    const radar = ctx.radar;
    if (!radar) return json(res, 404, { error: "this node does not run the radar; use the north node" });
    const wait = ctx.checkGate.take(clientIp(req));
    if (wait > 0) return json(res, 429, { error: "slow down", retryAfterMs: wait });
    const now = Date.now();
    const hours = clampInt(url.searchParams.get("hours"), 24, 1, 168);
    const limit = clampInt(url.searchParams.get("limit"), 20, 1, 100);
    // Rule-only coins are written only once confirmed at minute twenty: as minute-5 picks they would count survivors only.
    const picks = radar.signals(now, PUBLIC_DELAY_MS, "early").filter((s) => s.at >= now - hours * 3_600_000 && s.outcome && s.tier !== "rule");
    const entry = (s: Signal) => s.capAt5 ?? s.capAtSignal;
    const xOf = (s: Signal) => Math.round((s.outcome!.peakCap / Math.max(entry(s), 1e-9)) * 10) / 10;
    const ran = picks.filter((s) => xOf(s) >= PERFORMER_X).sort((a, b) => xOf(b) - xOf(a));
    res.setHeader("cache-control", "public, max-age=60");
    return json(res, 200, {
      hours,
      delayMin: Math.round(PUBLIC_DELAY_MS / 60_000),
      minX: PERFORMER_X,
      picks: picks.length,
      ran: ran.length,
      solUsd: solUsd(),
      rows: ran.slice(0, limit).map((s) => {
        const n = withNow(s);
        return { mint: s.mint, symbol: s.symbol, at: s.at, stage: s.stage ?? "candidate", tier: s.tier, capAt5: entry(s), peakCap: s.outcome!.peakCap, peakX: xOf(s), graduated: s.outcome!.graduated, capNow: n.capNow, ...(n.drained ? { drained: true } : {}) };
      }),
    });
  }
  // Community takeovers (chain/cto.ts): DexScreener's list with our record of the dev's sale. Public: the list is.
  if (path === "/v1/chain/cto" && req.method === "GET") {
    if (!cto) return json(res, 404, { error: "takeovers are read on the north node" });
    const devGone = url.searchParams.get("devGone") === "1";
    const limit = clampInt(url.searchParams.get("limit"), 100, 1, 500);
    res.setHeader("cache-control", "public, max-age=60");
    return json(res, 200, { rule: "DexScreener approved a community takeover; devGone when our record says the dev sold 90%+ of what it bought", takeovers: cto.list(5_000).filter((e) => !devGone || e.devGone).slice(0, limit) });
  }
  // The crowd signal (crowd.ts): live for holders and sibling nodes, an hour late for everyone else, like the radar.
  if (path === "/v1/radar/crowd" && (req.method === "GET" || req.method === "POST")) {
    if (!crowd) return json(res, 404, { error: "the crowd signal runs on the north node" });
    const peer = fromPeer(req);
    const wait = peer ? 0 : ctx.checkGate.take(clientIp(req));
    if (wait > 0) return json(res, 429, { error: "slow down", retryAfterMs: wait });
    const body = req.method === "POST" ? ((await readJson(req).catch(() => null)) as { guardian?: GuardianSession } | null) : null;
    const who = await access(req, body?.guardian ?? guardianHeader(req), (w) => ctx.holding.holds(w));
    const now = Date.now();
    const delay = who.ok ? 0 : PUBLIC_DELAY_MS;
    const limit = clampInt(url.searchParams.get("limit"), 200, 1, 2000);
    const out = {
      access: who.ok ? "live" : "delayed",
      delayMin: Math.round(delay / 60_000),
      rule: {
        early: `first buy within ${CROWD.earlyMs / 60_000} minutes, ${CROWD.minBuySol} SOL or more`,
        experienced: `${CROWD.minSold}+ coins sold in our wallet ledger`,
        loses: `under ${CROWD.loserWinRate * 100}% of sold coins above cost`,
        fires: `curve cap ${CROWD.minCapSol}+ SOL at minute five, ${CROWD.minExperienced}+ experienced early buyers, ${CROWD.minLoserShare * 100}%+ of them usually lose`,
      },
      book: { wallets: crowd.book?.size ?? 0, builtAt: crowd.book?.at ?? null },
      stats: crowd.signals.stats(now),
      solUsd: solUsd(),
      signals: crowd.signals.signals(now, delay).slice(0, limit).map((s) => {
        const f = tape.facts(s.mint);
        const cap = f ? (f.graduated ? tape.capNow(s.mint) : curveCap(f.curveSol)) : null;
        const capNow = cap == null ? null : Math.round(cap * 10) / 10;
        return { ...s, capNow, xNow: capNow == null ? null : Math.round((capNow / Math.max(s.capAtSignal, 1e-9)) * 100) / 100 };
      }),
    };
    res.setHeader("cache-control", "no-store");
    return json(res, who.ok ? 200 : 403, who.ok ? out : { error: who.state === "sign-in" ? "live signals are for holders: sign in with your wallet" : `live signals are for holders of ${HOLDER_MIN.toLocaleString("en-US")} $ZOOAGENCY`, state: who.state, min: HOLDER_MIN, mint: TOKEN_MINT, ...out });
  }
  if (path !== "/v1/radar" || (req.method !== "GET" && req.method !== "POST")) return false;
  const radar = ctx.radar;
  if (!radar) return json(res, 404, { error: "this node does not run the radar; use the north node" });
  const peer = fromPeer(req);
  const wait = peer ? 0 : ctx.checkGate.take(clientIp(req));
  if (wait > 0) return json(res, 429, { error: "slow down", retryAfterMs: wait });
  const body = req.method === "POST" ? ((await readJson(req).catch(() => null)) as { guardian?: GuardianSession } | null) : null;
  const who = await access(req, body?.guardian ?? guardianHeader(req), (w) => ctx.holding.holds(w));
  const now = Date.now();
  const asked = clampInt(url.searchParams.get("delay"), 0, 0, 7 * 24 * 60) * 60_000;
  const delay = who.ok ? asked : Math.max(asked, PUBLIC_DELAY_MS);
  const limit = clampInt(url.searchParams.get("limit"), 200, 1, 2000);
  const since = clampInt(url.searchParams.get("since"), 0, 0, Number.MAX_SAFE_INTEGER);
  // Confirmed signals for everyone (live or an hour late); the minute-five candidates only for holders who ask.
  const signals = radar.signals(now, delay).filter((s) => s.confirmedAt! > since).slice(0, limit).map(withNow);
  const early = who.ok && url.searchParams.get("stage") === "early";
  const out = {
    access: who.ok ? "live" : "delayed",
    delayMin: Math.round(delay / 60_000),
    model: { frozenAt: FROZEN.frozenAt, tiers: { strong: "top 0.5% of the runner or graduation model", watch: "top 1% of either" } },
    stats: radar.stats(now),
    solUsd: solUsd(),
    today: { scored: radar.scored.day === new Date(now).toISOString().slice(0, 10) ? radar.scored.n : 0, signals: radar.todayCount(now), lastSignalAt: radar.lastSignalAt() },
    confirm: { upX: CONFIRM_UP, devSoldUnder: CONFIRM_DEV_SOLD, atMin: 20 },
    signals,
    ...(early ? { candidates: radar.signals(now, delay, "early").filter((s) => s.at > since).slice(0, limit).map(withNow) } : {}),
  };
  res.setHeader("cache-control", "no-store");
  if (who.ok) return json(res, 200, out);
  return json(res, 403, {
    error: who.state === "sign-in" ? "live signals are for holders: sign in with your wallet" : `live signals are for holders of ${HOLDER_MIN.toLocaleString("en-US")} $ZOOAGENCY`,
    state: who.state,
    min: HOLDER_MIN,
    mint: TOKEN_MINT,
    ...out,
  });
}
