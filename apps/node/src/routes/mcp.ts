import type { IncomingMessage, ServerResponse } from "node:http";
import type { RouteContext } from "./context.ts";
import { clientIp, json, readJson, SOLANA_ADDRESS } from "./http.ts";
import { type calibration, DEFAULT_STRATEGY, labOf } from "../chain/lab-api.ts";
import { labReader } from "../chain/lab-reader.ts";

/** The lab's calibration from the lab worker (kept ten minutes there), or null when this node has no lab or it failed. */
async function labCalibration(): Promise<ReturnType<typeof calibration> | null> {
  const r = labReader();
  if (!r) return null;
  try {
    return JSON.parse(await r.ask({ fn: "calibration" })) as ReturnType<typeof calibration>;
  } catch {
    return null;
  }
}

/**
 * ZOO pre-trade MCP server (built Dec 2026 for the Long Tail AI Agents track): what a trading agent should know before
 * it buys a Solana launch, as Model Context Protocol tools over Streamable HTTP, stateless (POST /mcp, JSON responses).
 *
 * Every answer joins two sources: our own chain reading (who launched it, who sniped it, the odds at minute five) and
 * CoinGecko's onchain API (the coin's pools, their liquidity, price and volume), plus the Odds Lab's record of how odds
 * like these did on CoinGecko's candles. The CoinGecko key stays on this server.
 */

const PROTOCOL = "2025-06-18";
const CG = "https://pro-api.coingecko.com/api/v3/onchain/networks/solana";
const VERSION = "1.0.0";

type Json = Record<string, unknown>;
interface Tool {
  name: string;
  title: string;
  description: string;
  inputSchema: Json;
  run: (args: Json, ctx: Ctx) => Promise<Json>;
}
interface Ctx {
  self: string;
}

const mintArg = { type: "string", description: "The token's mint address on Solana (base58)." };
const lineDesc = "Market cap line: 0 = about $6K (85 SOL), 1 = about $22K (300 SOL), 2 = about $51K (700 SOL), 3 = about $102K (1,400 SOL).";

/* ----- CoinGecko onchain: the coin's pools, cached a minute ----- */

const cgCache = new Map<string, { at: number; body: unknown }>();
async function cg<T>(path: string): Promise<T | null> {
  const key = process.env.COINGECKO_API_KEY;
  if (!key) return null;
  const hit = cgCache.get(path);
  if (hit && Date.now() - hit.at < 60_000) return hit.body as T;
  const r = await fetch(`${CG}${path}`, { headers: { "x-cg-pro-api-key": key, accept: "application/json" }, signal: AbortSignal.timeout(10_000) }).catch(() => null);
  if (!r?.ok) return null;
  const body = (await r.json()) as T;
  cgCache.set(path, { at: Date.now(), body });
  if (cgCache.size > 2_000) cgCache.delete(cgCache.keys().next().value!);
  return body;
}

interface CgPool {
  attributes: { address: string; name: string; reserve_in_usd?: string; fdv_usd?: string; base_token_price_usd?: string; base_token_price_quote_token?: string; volume_usd?: { h1?: string; h24?: string }; price_change_percentage?: { m5?: string; h1?: string; h24?: string }; transactions?: { h1?: { buys: number; sells: number } } };
  relationships?: { dex?: { data?: { id?: string } }; base_token?: { data?: { id?: string } } };
}

async function marketOf(mint: string) {
  const pools = await cg<{ data: CgPool[] }>(`/tokens/${mint}/pools?page=1`);
  const list = (pools?.data ?? []).filter((p) => p.relationships?.base_token?.data?.id === `solana_${mint}`);
  if (!list.length) return { listed: false as const, source: "CoinGecko onchain API" };
  const n = (s?: string) => (s == null ? null : Number(s));
  const top = [...list].sort((a, b) => (n(b.attributes.reserve_in_usd) ?? 0) - (n(a.attributes.reserve_in_usd) ?? 0))[0]!;
  const a = top.attributes;
  const price = n(a.base_token_price_usd);
  const quote = n(a.base_token_price_quote_token);
  return {
    listed: true as const,
    source: "CoinGecko onchain API",
    pool: a.address,
    dex: top.relationships?.dex?.data?.id ?? null,
    priceUsd: price,
    solUsd: price && quote ? Math.round((price / quote) * 100) / 100 : null,
    fdvUsd: n(a.fdv_usd),
    liquidityUsd: n(a.reserve_in_usd),
    volumeUsd: { h1: n(a.volume_usd?.h1), h24: n(a.volume_usd?.h24) },
    priceChangePct: { m5: n(a.price_change_percentage?.m5), h1: n(a.price_change_percentage?.h1), h24: n(a.price_change_percentage?.h24) },
    tradesH1: a.transactions?.h1 ?? null,
    pools: list.length,
  };
}

/** Price impact of a buy on a constant-product pool holding half its liquidity in SOL, and the largest buy under 2%. */
function impactOf(liquidityUsd: number | null, solUsd: number | null, sizeSol: number) {
  if (!liquidityUsd || !solUsd) return null;
  const reserveSol = liquidityUsd / 2 / solUsd;
  const impact = sizeSol / (reserveSol + sizeSol);
  return { reserveSol: Math.round(reserveSol * 10) / 10, impactPct: Math.round(impact * 1000) / 10, maxSolUnder2Pct: Math.round(((0.02 * reserveSol) / 0.98) * 100) / 100 };
}

/** How launches given odds like these did on CoinGecko's candles, from the Odds Lab. */
async function recordFor(p: number, line = 0) {
  const rung = (await labCalibration())?.rungs[line];
  const b = rung?.bins.find((x) => p >= x.from && (p < x.to || x.to >= 1));
  if (!rung || !b) return null;
  return { lineSol: rung.capSol, oddsBand: [b.from, b.to], coins: b.coins, passed: b.actual, everyLaunchPassed: rung.base, auc: rung.auc, enough: b.coins >= 30 };
}

/** Launches the lab has seen under the same ticker in the last three days: a name launched dozens of times is a farm. */
function clonesOf(symbol: string | undefined): number {
  const lab = labOf();
  if (!lab || !symbol) return 0;
  const r = lab.db.prepare("SELECT count(*) AS n FROM lab_coins WHERE symbol = ? AND created_at > ?").get(symbol, Date.now() - 3 * 86_400_000) as { n: number } | undefined;
  return Number(r?.n ?? 0);
}

async function checkOf(self: string, mint: string) {
  const r = await fetch(`${self}/v1/check/${mint}`, { signal: AbortSignal.timeout(15_000) }).catch(() => null);
  if (!r?.ok) return null;
  return (await r.json()) as { verdict: string; score: number; symbol?: string; reasons: string[]; createdAt?: number; odds?: { run: number; vsAverage: number; ladder?: Array<{ capSol: number; p: number }>; devDumps?: number } };
}

const TOOLS: Tool[] = [
  {
    name: "pre_trade_check",
    title: "Pre-trade check",
    description:
      "Call before buying a Solana launch. Returns one decision (refuse, caution or ok), the reasons in plain words, our odds that it passes the next market caps with how odds like these did on CoinGecko's candles, the pool's liquidity and price from CoinGecko, and the price impact of your size with the largest buy under 2% impact.",
    inputSchema: { type: "object", properties: { mint: mintArg, sizeSol: { type: "number", description: "What you plan to buy, in SOL. Default 0.5.", minimum: 0.001, maximum: 1000 } }, required: ["mint"] },
    async run(args, ctx) {
      const mint = String(args.mint);
      const size = Number(args.sizeSol ?? 0.5);
      const [check, market] = await Promise.all([checkOf(ctx.self, mint), marketOf(mint)]);
      const impact = market.listed ? impactOf(market.liquidityUsd, market.solUsd, size) : null;
      const record = check?.odds ? await recordFor(check.odds.run, 0) : null;
      const why: string[] = [];
      let decision: "refuse" | "caution" | "ok" = "ok";
      if (!check) {
        decision = "caution";
        why.push("our chain reading has no answer for this coin");
      } else if (check.verdict === "avoid") {
        decision = "refuse";
        why.push(...check.reasons.slice(0, 3));
      } else if (check.verdict === "caution") {
        decision = "caution";
        why.push(...check.reasons.slice(0, 2));
      }
      const clones = clonesOf(check?.symbol);
      if (clones >= 5) {
        if (decision === "ok") decision = "caution";
        why.unshift(`the ticker ${check?.symbol} was launched ${clones} times in three days: copies of one name are usually a farm`);
      }
      if (!market.listed) {
        if (decision === "ok") decision = "caution";
        why.push("CoinGecko lists no pool for it: no independent price or liquidity");
      } else if (impact && impact.impactPct > 10) {
        decision = "refuse";
        why.push(`a ${size} SOL buy moves the price about ${impact.impactPct}%: the pool holds about ${impact.reserveSol} SOL`);
      } else if (impact && impact.impactPct > 3 && decision === "ok") {
        decision = "caution";
        why.push(`a ${size} SOL buy moves the price about ${impact.impactPct}%; under 2% means at most ${impact.maxSolUnder2Pct} SOL`);
      }
      return {
        mint,
        symbol: check?.symbol ?? null,
        decision,
        why,
        verdict: check ? { verdict: check.verdict, score: check.score, reasons: check.reasons } : null,
        odds: check?.odds
          ? { passFirstLine: check.odds.run, vsAverageLaunch: check.odds.vsAverage, ladder: check.odds.ladder ?? [], devDumpsLater: check.odds.devDumps ?? null, record }
          : null,
        market,
        sizeSol: size,
        impact,
        sameTickerLaunches3d: clones,
        xray: `https://zooaiagency.com/xray?mint=${mint}`,
        note: "Odds are chances, not promises: most launches fail whatever they say. Market data provided by CoinGecko.",
      };
    },
  },
  {
    name: "token_verdict",
    title: "Token verdict",
    description: "Our verdict on a Solana token from the chain: avoid, caution or no red flags, every reason in plain words, the dev's record, snipers and bundles, and the odds at minute five.",
    inputSchema: { type: "object", properties: { mint: mintArg }, required: ["mint"] },
    async run(args, ctx) {
      const c = await checkOf(ctx.self, String(args.mint));
      return c ? (c as unknown as Json) : { error: "no answer for this mint" };
    },
  },
  {
    name: "token_market",
    title: "Token market (CoinGecko)",
    description: "The token's pools on Solana from CoinGecko's onchain API: the deepest pool, its DEX, price, FDV, liquidity, 1 h and 24 h volume and price change, and trades in the last hour.",
    inputSchema: { type: "object", properties: { mint: mintArg }, required: ["mint"] },
    async run(args) {
      return marketOf(String(args.mint));
    },
  },
  {
    name: "odds_record",
    title: "Odds record",
    description: `How our minute-five odds have done, graded on CoinGecko's onchain candles by the Odds Lab: per odds band, how many launches passed the line, the base rate and the AUC. ${lineDesc}`,
    inputSchema: { type: "object", properties: { line: { type: "integer", minimum: 0, maximum: 3, description: lineDesc } } },
    async run(args) {
      const c = await labCalibration();
      if (!c) return { error: "the lab runs on north only" };
      const k = Math.min(3, Math.max(0, Number(args.line ?? 1)));
      const r = c.rungs[k]!;
      return { source: c.source, launchesGraded: c.coins, notOnCoinGecko: c.notListed, lineSol: r.capSol, lineUsd: c.solUsd ? Math.round(r.capSol * c.solUsd) : null, everyLaunchPassed: r.base, auc: r.auc, bands: r.bins };
    },
  },
  {
    name: "backtest_strategy",
    title: "Backtest a strategy",
    description: `Replays a rule on CoinGecko's onchain minute candles for every graded launch: buy coins whose odds on a line were at least minOdds, at entryMin minutes after launch, take profit in steps, stop out, sell the rest after holdMin. A fee per fill and pool slippage are paid. ${lineDesc}`,
    inputSchema: {
      type: "object",
      properties: {
        line: { type: "integer", minimum: 0, maximum: 3, description: lineDesc },
        minOdds: { type: "number", minimum: 0, maximum: 1, description: "Minimum odds on that line, 0 to 1. Default 0.1." },
        entryMin: { type: "integer", minimum: 1, maximum: 240, description: "Minutes after launch to buy. Default 5." },
        takeProfit: { type: "array", items: { type: "object", properties: { x: { type: "number", minimum: 1.01 }, part: { type: "number", minimum: 0.01, maximum: 1 } }, required: ["x", "part"] }, description: "Sell `part` of the position at `x` times entry. Default [{x:1.5,part:0.5},{x:2,part:0.5}]." },
        stop: { type: "number", minimum: 0.05, maximum: 0.95, description: "Stop loss below entry, 0.4 = -40%. Default 0.4." },
        holdMin: { type: "integer", minimum: 5, maximum: 1440, description: "Sell what is left after this many minutes. Default 360." },
        sizeSol: { type: "number", minimum: 0.01, maximum: 50, description: "Size per trade in SOL, for slippage. Default 0.5." },
      },
    },
    async run(args) {
      const reader = labReader();
      if (!reader) return { error: "the lab runs on north only" };
      const num = (v: unknown, d: number, lo: number, hi: number) => (Number.isFinite(Number(v)) && v !== undefined ? Math.min(hi, Math.max(lo, Number(v))) : d);
      const tp = Array.isArray(args.takeProfit) ? (args.takeProfit as Array<{ x: number; part: number }>).filter((s) => s.x > 1 && s.part > 0).slice(0, 4) : [];
      const s = {
        ...DEFAULT_STRATEGY,
        rung: num(args.line, 1, 0, 3),
        minP: num(args.minOdds, 0.1, 0, 1),
        entryMin: num(args.entryMin, 5, 1, 240),
        takeProfit: tp.length ? tp : DEFAULT_STRATEGY.takeProfit,
        stop: num(args.stop, 0.4, 0.05, 0.95),
        maxHoldMin: num(args.holdMin, 360, 5, 1440),
        sizeSol: num(args.sizeSol, 0.5, 0.01, 50),
        feePct: 1.25,
        tipSol: 0.002,
      };
      try {
        return JSON.parse(await reader.ask({ fn: "backtest", s })) as Json;
      } catch (error) {
        return { error: (error as Error).message };
      }
    },
  },
];

/* ----- the protocol: JSON-RPC 2.0 over POST, no sessions ----- */

const perIp = new Map<string, number[]>();
const LIMIT_PER_MIN = 60;
function allowed(ip: string): boolean {
  const now = Date.now();
  const xs = (perIp.get(ip) ?? []).filter((t) => now - t < 60_000);
  if (xs.length >= LIMIT_PER_MIN) return false;
  xs.push(now);
  perIp.set(ip, xs);
  if (perIp.size > 10_000) perIp.delete(perIp.keys().next().value!);
  return true;
}

interface Rpc {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Json;
}

export async function answer(m: Rpc, ctx: Ctx): Promise<Json | null> {
  const ok = (result: unknown) => ({ jsonrpc: "2.0", id: m.id ?? null, result });
  const err = (code: number, message: string) => ({ jsonrpc: "2.0", id: m.id ?? null, error: { code, message } });
  if (m.id === undefined) return null; // a notification: nothing to answer
  switch (m.method) {
    case "initialize":
      return ok({
        protocolVersion: typeof m.params?.protocolVersion === "string" ? m.params.protocolVersion : PROTOCOL,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "zooai-pre-trade", title: "ZOOAI pre-trade check", version: VERSION },
        instructions: "Call pre_trade_check before buying any Solana launch and follow its decision: refuse means do not buy. Odds are chances, most launches fail. Market data provided by CoinGecko.",
      });
    case "ping":
      return ok({});
    case "tools/list":
      return ok({ tools: TOOLS.map(({ run: _run, ...t }) => t) });
    case "tools/call": {
      const name = String(m.params?.name ?? "");
      const tool = TOOLS.find((t) => t.name === name);
      if (!tool) return err(-32602, `unknown tool: ${name}`);
      const args = (m.params?.arguments ?? {}) as Json;
      if ("mint" in (tool.inputSchema.properties as Json) && !SOLANA_ADDRESS.test(String(args.mint ?? ""))) {
        return ok({ isError: true, content: [{ type: "text", text: "mint must be a Solana token address (base58)" }] });
      }
      try {
        const out = await tool.run(args, ctx);
        return ok({ content: [{ type: "text", text: JSON.stringify(out, null, 2) }], structuredContent: out });
      } catch (e) {
        return ok({ isError: true, content: [{ type: "text", text: `failed: ${(e as Error).message}` }] });
      }
    }
    default:
      return err(-32601, `method not found: ${m.method}`);
  }
}

const MAX_BATCH = 5;

export async function mcpRoutes(ctx: RouteContext, req: IncomingMessage, res: ServerResponse, _url: URL, path: string): Promise<boolean> {
  if (path === "/.well-known/mcp/server-card.json" && req.method === "GET") {
    return (json(res, 200, { name: "zooai-pre-trade", title: "ZOOAI pre-trade check", version: VERSION, transport: { type: "streamable-http", url: "https://north.zooaiagency.com/mcp" }, tools: TOOLS.map((t) => ({ name: t.name, title: t.title, description: t.description })) }), true);
  }
  if (path !== "/mcp") return false;
  if (req.method === "GET" || req.method === "DELETE") {
    // Stateless: no server-sent stream and no session to end.
    res.writeHead(405, { allow: "POST" }).end();
    return true;
  }
  if (req.method !== "POST") return false;
  if (!allowed(clientIp(req))) return (json(res, 429, { jsonrpc: "2.0", id: null, error: { code: -32000, message: "rate limited: 60 calls a minute" } }), true);
  let body: unknown;
  try {
    body = await readJson(req);
  } catch {
    return (json(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } }), true);
  }
  const at = ctx.serverAddress();
  const port = typeof at === "object" && at ? at.port : Number(process.env.PORT ?? 8787);
  const c: Ctx = { self: `http://127.0.0.1:${port}` };
  const batch = Array.isArray(body);
  // A batch is charged per message, and kept small: each tools/call runs a check and a market read.
  if (batch && ((body as unknown[]).length === 0 || (body as unknown[]).length > MAX_BATCH)) return (json(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32600, message: `a batch holds 1 to ${MAX_BATCH} messages` } }), true);
  if (batch) for (let i = 1; i < (body as unknown[]).length; i++) if (!allowed(clientIp(req))) return (json(res, 429, { jsonrpc: "2.0", id: null, error: { code: -32000, message: "rate limited: 60 calls a minute" } }), true);
  const out = (await Promise.all((batch ? (body as unknown[]) : [body]).map((m) => answer(m as Rpc, c)))).filter(Boolean);
  if (!out.length) {
    res.writeHead(202).end();
    return true;
  }
  return (json(res, 200, batch ? out : out[0]), true);
}
