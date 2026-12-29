import { promisify } from "node:util";
import { brotliCompress, constants as zlibConstants, gzip } from "node:zlib";
import type { IncomingMessage, ServerResponse } from "node:http";
import { lineage } from "../chain/lineage.ts";
import { socials } from "../chain/socials.ts";
import { holderReport, holdersEnabled, walletHoldings } from "../chain/holders.ts";
import { guardStateOf } from "../chain/guard.ts";
import { feedBody } from "../chain/feed.ts";
import { capNowSol, liveOdds, oddsAbove, sectionOf } from "../chain/live-odds.ts";
import { loopOf, loopEnabled } from "../chain/loop.ts";
import { outflowsEnabled, cachedOutflows } from "../chain/outflows.ts";
import { tape, type TradeView } from "../chain/pump.ts";
import { solUsd } from "../chain/price.ts";
import { oddsRecord } from "../chain/odds-record.ts";
import { DEFAULT_STRATEGY } from "../chain/lab-api.ts";
import { labReader, type LabAsk } from "../chain/lab-reader.ts";
import { route, ROUTE, norm, fromPeer, clientIp, claimStream, readJson, clampInt, json } from "./http.ts";
import type { RouteContext } from "./context.ts";

/** Open live charts across all coins: past this a new one waits (each is one socket and a 200 ms timer). */
const LIVE_MAX = 3_000;
/** Live feed streams open at once, and the boards one can ask for. */
const FEED_LIVE_MAX = 500;
const FEED_SECTIONS = ["new", "soon", "migrated"] as const;
let feedWatchers = 0;

const gtCache = new Map<string, { at: number; status: number; body: string }>();
/** Paid on-chain reads when the public API refuses: counted per UTC day, none without a key. */
const GT_PAID_PER_DAY = 3_000;
const gtPaid = {
  day: "",
  used: 0,
  take(): boolean {
    if (!process.env.COINGECKO_API_KEY) return false;
    const d = new Date().toISOString().slice(0, 10);
    if (d !== this.day) [this.day, this.used] = [d, 0];
    if (this.used >= GT_PAID_PER_DAY) return false;
    this.used += 1;
    return true;
  },
};
function sendGt(res: ServerResponse, status: number, body: string): true {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "public, max-age=20" });
  res.end(body);
  return true;
}

/** The Lab field, built and compressed at most once every ten minutes. */
const brotliAsync = promisify(brotliCompress);
const gzipAsync = promisify(gzip);
/** The field's answer compressed once per build (5 MB of JSON), off the event loop, kept until the reader builds a new one. */
let fieldPacked: { body: string; raw: Buffer; br: Buffer; gz: Buffer } | null = null;

/** A lab answer from the lab worker; a lab that cannot answer says so in a 503 the page reads as "try again". */
async function labAnswer(res: ServerResponse, a: LabAsk, maxAge: number): Promise<string | null> {
  const r = labReader();
  if (!r) {
    json(res, 404, { error: "the lab runs on north" });
    return null;
  }
  try {
    const body = await r.ask(a);
    res.setHeader("cache-control", `public, max-age=${maxAge}`);
    return body;
  } catch (error) {
    json(res, 503, { error: (error as Error).message });
    return null;
  }
}
const sendText = (res: ServerResponse, body: string): true => {
  res.writeHead(200, { "content-type": "application/json" });
  res.end(body);
  return true;
};

/** The tapes' status, tool prints and one token as the stream saw it. */
export async function chainReadRoutes(ctx: RouteContext, req: IncomingMessage, res: ServerResponse, url: URL, path: string): Promise<boolean> {
  if (req.method === "GET" && path === "/v1/chain") {
    return json(res, 200, tape.status());
  }
  // A tool print: what it is and the launches made with it, so a reader can see the farm behind a fresh wallet.
  if (req.method === "GET" && path === "/v1/chain/tools") {
    res.setHeader("cache-control", "public, max-age=60");
    return json(res, 200, { hours: 48, tools: tape.topPrints(clampInt(url.searchParams.get("limit"), 20, 1, 100)) });
  }
  const toolKey = /^\/v1\/chain\/tool\/(s?[0-9a-f]{6})$/.exec(path);
  if (req.method === "GET" && toolKey) {
    const record = tape.printRecord(toolKey[1]!);
    if (!record) return json(res, 404, { error: "no launch with this tool print in the last two days" });
    res.setHeader("cache-control", "public, max-age=30");
    return json(res, 200, { ...record, recent: tape.printLaunches(toolKey[1]!, clampInt(url.searchParams.get("limit"), 20, 1, 100)) });
  }
  // An operator: the wallets a wallet signed transactions with, what they launched, and the transactions that prove it.
  const operator = /^\/v1\/chain\/operator\/([1-9A-HJ-NP-Za-km-z]{32,44})$/.exec(path);
  if (req.method === "GET" && operator) {
    const record = tape.operatorOf(operator[1]!);
    if (!record) return json(res, 404, { error: "this wallet has not signed a transaction together with another wallet the stream saw" });
    res.setHeader("cache-control", "public, max-age=30");
    const { members, root, ...counts } = record;
    return json(res, 200, { ...counts, members: members.slice(0, clampInt(url.searchParams.get("limit"), 50, 1, 500)), proof: tape.operators.proof(root, 5), joinedPairs: tape.operators.joined });
  }
  // Smart wallets: the best realized SOL over 90 days, recent coins weighing more, one wallet per funder, operators out.
  if (req.method === "GET" && path === "/v1/chain/smart") {
    const list = ctx.smart?.current;
    if (!list) return json(res, 404, { error: "the smart wallets list is built once a day on the node with the long memory" });
    res.setHeader("cache-control", "public, max-age=300");
    return json(res, 200, { ...list, wallets: list.wallets.slice(0, clampInt(url.searchParams.get("limit"), 100, 1, 200)), note: "realized SOL on pump.fun curve and PumpSwap trades only: coins still held count their buys against what was sold so far; fees and other venues are not seen" });
  }
  // The operator graph: launch wallets tied on chain across launches, by any one of them.
  const group = /^\/v1\/chain\/operators\/([1-9A-HJ-NP-Za-km-z]{32,44})$/.exec(path);
  if (req.method === "GET" && group) {
    if (!ctx.opGraph) return json(res, 404, { error: "the operator graph runs on the node with the long memory" });
    const s = ctx.opGraph.summary(group[1]!, { members: clampInt(url.searchParams.get("limit"), 50, 1, 500), near: 20 });
    if (!s) return json(res, 404, { error: "no on-chain tie puts this wallet in a group with another launch wallet" });
    res.setHeader("cache-control", "public, max-age=60");
    return json(res, 200, { ...s, note: "joined only by on-chain ties (same funder, SOL between launch wallets, shared early snipers, a private launch tool); accounts are evidence, never a tie on their own" });
  }
  const chainToken = ROUTE.chainToken.exec(path);
  if (req.method === "GET" && chainToken) {
    const a = norm(chainToken[1]!);
    const found = tape.token(a);
    return found ? json(res, 200, { chain: "solana", ...found }) : json(res, 404, { error: "not on the stream" });
  }
  return false;
}

/** Cabals from the long memory and where tokens were seen on X. */
export async function cabalRoutes(ctx: RouteContext, req: IncomingMessage, res: ServerResponse, url: URL, path: string): Promise<boolean> {
  const { cabals, mentions, checkGate } = ctx;
  // Cabals: the wallets that work as one hand, from the long memory.
  if (req.method === "GET" && path === "/v1/cabals") {
    if (!cabals) return json(res, 404, { error: "this node keeps no chain history; use the north node" });
    res.setHeader("cache-control", "public, max-age=300");
    return json(res, 200, { builtAt: cabals.builtAt || null, count: cabals.count(), cabals: cabals.top(clampInt(url.searchParams.get("limit"), 50, 1, 200)).map((c) => ({ ...c, members: c.members.slice(0, 8) })) });
  }
  const cabalOf = /^\/v1\/cabal\/(\d{1,9})$/.exec(path);
  if (req.method === "GET" && cabalOf) {
    if (!cabals) return json(res, 404, { error: "this node keeps no chain history; use the north node" });
    const c = cabals.get(Number(cabalOf[1]));
    if (!c) return json(res, 404, { error: "no cabal with this number" });
    res.setHeader("cache-control", "public, max-age=120");
    const live = cabals.live(c.id, tape).map((l) => ({ ...l, chain: "solana" as const })).sort((a, b) => b.createdAt - a.createdAt);
    return json(res, 200, { ...c, live });
  }
  // The extension saw a token in a post: who posted it and when. Public posts, nothing about the reader.
  if (req.method === "POST" && path === "/v1/seen") {
    if (!mentions) return json(res, 404, { error: "this node keeps no mentions; use the north node" });
    const caller = clientIp(req);
    if (checkGate.take(caller) > 0) return json(res, 429, { error: "slow down" });
    const body = (await readJson(req).catch(() => null)) as { mint?: unknown; handle?: unknown; url?: unknown; postAt?: unknown } | null;
    const ok = Boolean(body && mentions.note(body));
    return json(res, ok ? 200 : 400, { ok });
  }
  const mentionsOf = route("/v1/mentions/ADDR").exec(path);
  if (req.method === "GET" && mentionsOf) {
    if (!mentions) return json(res, 404, { error: "this node keeps no mentions; use the north node" });
    res.setHeader("cache-control", "no-store");
    return json(res, 200, { mint: norm(mentionsOf[1]!), mentions: mentions.of(norm(mentionsOf[1]!)) });
  }
  return false;
}

/** A cell a stranger named (a ticker): quoted, and a leading = + - @ made text so a spreadsheet never runs it. */
export const csvCell = (v: string) => `"${(/^[=+\-@\t\r]/.test(v) ? `'${v}` : v).replace(/"/g, '""')}"`;

/** Holders, reused socials, usage, builders, paymasters, outflows, ruggers, the live feed and clean launches. */
export async function chainBoardRoutes(ctx: RouteContext, req: IncomingMessage, res: ServerResponse, url: URL, path: string): Promise<boolean> {
  const { history, deepGate, outflowsOf, usage, cache } = ctx;
  const holdersOf = /^\/v1\/chain\/holders\/([1-9A-HJ-NP-Za-km-z]{32,44})$/.exec(path);
  if (req.method === "GET" && holdersOf) {
    if (!holdersEnabled()) return json(res, 404, { error: "no RPC configured on this node" });
    const report = await holderReport(holdersOf[1]!);
    return report ? json(res, 200, report) : json(res, 404, { error: "no holders found" });
  }
  // X accounts, X communities and Telegram groups reused across launches, the most-dumped first.
  if (req.method === "GET" && path === "/v1/chain/socials") {
    return json(res, 200, { hours: 48, days: socials.windowDays, read: socials.size, accounts: socials.reused(clampInt(url.searchParams.get("limit"), 30, 1, 100)) });
  }
  if (req.method === "GET" && path === "/v1/usage") {
    return json(res, 200, await usage.view());
  }
  if (req.method === "GET" && path === "/v1/chain/builders") {
    return json(res, 200, { builders: tape.builders(clampInt(url.searchParams.get("limit"), 20, 1, 50)) });
  }
  const pmOf = /^\/v1\/chain\/paymaster\/([1-9A-HJ-NP-Za-km-z]{32,44})$/.exec(path);
  if (req.method === "GET" && pmOf) {
    const caller = clientIp(req);
    if (!fromPeer(req)) { const w = deepGate.take(caller); if (w > 0) return json(res, 429, { error: "slow down", retryAfterMs: w }); }
    const funder = pmOf[1]!;
    const devs = lineage.devsOf(funder);
    if (!devs.size) return json(res, 404, { error: "this wallet has not been seen funding any dev the zoo traced" });
    if (!loopEnabled()) return json(res, 200, { funder, devs: devs.size, loop: null, note: "no RPC configured for the reverse trace" });
    return json(res, 200, (await loopOf(funder, devs)) ?? { funder, devs: devs.size, loop: null });
  }
  // Where the SOL went after the dump: the dev's and its selling wallets' transfers out in the day after the launch.
  const outOf = /^\/v1\/chain\/outflows\/([1-9A-HJ-NP-Za-km-z]{32,44})$/.exec(path);
  if (req.method === "GET" && outOf) {
    const mint = outOf[1]!;
    if (!tape.token(mint) && !history?.has(mint)) return json(res, 404, { error: "not a launch the zoo kept" });
    if (!outflowsEnabled()) return json(res, 200, { mint, flows: null, note: "no RPC configured for the trace" });
    // A trace someone else already paid for answers free.
    if (!cachedOutflows(mint) && !fromPeer(req)) {
      const caller = clientIp(req);
      const w = deepGate.take(caller);
      if (w > 0) return json(res, 429, { error: "slow down", retryAfterMs: w });
    }
    const report = await outflowsOf(mint);
    res.setHeader("cache-control", "no-store");
    // The dev's own history unread is a failed trace, not "nothing sent": say so instead of showing an empty map.
    if (report && !report.wallets[0]?.read) return json(res, 200, { mint, flows: null, note: "the trace could not read the dev's transfers right now" });
    return json(res, 200, report ?? { mint, flows: null });
  }
  if (req.method === "GET" && path === "/v1/chain/paymasters") {
    res.setHeader("cache-control", "public, max-age=60");
    return json(res, 200, { paymasters: lineage.topFunders(clampInt(url.searchParams.get("limit"), 50, 1, 200), clampInt(url.searchParams.get("min"), 3, 2, 50)) });
  }
  if (req.method === "GET" && path === "/v1/chain/funding") {
    res.setHeader("cache-control", "public, max-age=60");
    return json(res, 200, lineage.funderStats());
  }
  if (req.method === "GET" && path === "/v1/chain/ruggers") {
    // The tape's worst devs, each marked with its chain (Solana only since 2026-11-20).
    const limit = clampInt(url.searchParams.get("limit"), 20, 1, 50);
    const only = url.searchParams.get("chain");
    const ruggers = only && only !== "solana" ? [] : tape.ruggers(limit).map((r) => ({ ...r, chain: "solana" as const }))
      .sort((a, b) => b.dumped - a.dumped || b.launches48h - a.launches48h)
      .slice(0, limit);
    return json(res, 200, { hours: 48, ruggers });
  }
  // GeckoTerminal through the node, cached: candles and pools for minutes and coins our stream does not hold. One
  // shared cache instead of every browser asking (their public API allows about 30 calls a minute per address).
  if (req.method === "GET" && path.startsWith("/v1/chain/gt/networks/")) {
    const rest = path.slice("/v1/chain/gt".length);
    if (!/^\/networks\/(solana|bsc|base)\/(tokens|pools)\/[0-9A-Za-z]{20,64}(\/(pools|ohlcv\/(minute|hour)|trades))?$/.test(rest)) return json(res, 400, { error: "not a path this proxy reads" });
    const key = rest + url.search;
    const hit = gtCache.get(key);
    const ttl = rest.includes("ohlcv/hour") || url.search.includes("aggregate=15") ? 5 * 60_000 : rest.includes("ohlcv") || rest.endsWith("/trades") ? 30_000 : 10 * 60_000;
    if (hit && Date.now() - hit.at < ttl) return sendGt(res, hit.status, hit.body);
    let r = await fetch(`https://api.geckoterminal.com/api/v2${key}`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(8_000) }).catch(() => null);
    // The public API is shared by every caller from this address and runs out at about 30 a minute: then the same read
    // goes to CoinGecko's paid on-chain API (same paths), a few thousand a day at most so the lab keeps its monthly credits.
    if ((!r || r.status === 429) && !(r?.status === 429 && hit) && gtPaid.take()) {
      const paid = await fetch(`https://pro-api.coingecko.com/api/v3/onchain${key}`, { headers: { accept: "application/json", "x-cg-pro-api-key": process.env.COINGECKO_API_KEY! }, signal: AbortSignal.timeout(8_000) }).catch(() => null);
      if (paid) r = paid;
    }
    if (!r) return hit ? sendGt(res, hit.status, hit.body) : json(res, 502, { error: "GeckoTerminal did not answer" });
    const body = await r.text();
    // Rate limited: the last good answer, however old, beats none.
    if (r.status === 429 && hit) return sendGt(res, hit.status, hit.body);
    if (r.ok) {
      gtCache.set(key, { at: Date.now(), status: r.status, body });
      if (gtCache.size > 5_000) gtCache.delete(gtCache.keys().next().value!);
    }
    return sendGt(res, r.status, body);
  }
  // ZOO Odds Lab: our minute-five odds graded on CoinGecko's candles, and strategies backtested on them.
  if (req.method === "GET" && path === "/v1/lab/calibration") {
    const body = await labAnswer(res, { fn: "calibration" }, 120);
    return body === null ? true : sendText(res, body);
  }
  if (req.method === "GET" && path === "/v1/lab/screen") {
    const q = url.searchParams;
    const num = (k: string, d: number, lo: number, hi: number) => {
      const v = Number(q.get(k));
      return Number.isFinite(v) && q.get(k) !== null ? Math.min(hi, Math.max(lo, v)) : d;
    };
    const on = (k: string) => q.get(k) === "1";
    const tp = (q.get("tp") ?? "1.5:0.5,2:0.5").split(",").slice(0, 4).map((x) => x.split(":").map(Number)).filter(([x, part]) => x! > 1 && part! > 0).map(([x, part]) => ({ x: x!, part: Math.min(1, part!) }));
    const rung = num("rung", 1, 0, 3);
    const f = { rung, minP: num("minP", 0, 0, 1), minVolSol: num("minVol", 0, 0, 100_000), notAvoid: on("notAvoid"), noSerial: on("noSerial"), noClones: on("noClones"), crowd: on("crowd") };
    const s = { ...DEFAULT_STRATEGY, rung, entryMin: num("entry", 5, 1, 240), takeProfit: tp.length ? tp : DEFAULT_STRATEGY.takeProfit, stop: num("stop", 0.4, 0.05, 0.95), maxHoldMin: num("hold", 360, 5, 1440), trail: q.get("trail") !== null ? num("trail", 0, 0, 0.9) || undefined : DEFAULT_STRATEGY.trail, sizeSol: num("size", 0.5, 0.01, 50), feePct: num("fee", 1.25, 0, 5), tipSol: num("tip", 0.002, 0, 0.1) };
    const csv = q.get("format") === "csv";
    const body = await labAnswer(res, { fn: "screen", f, s, opts: { list: csv || on("list") } }, 60);
    if (body === null) return true;
    if (csv) {
      const out = JSON.parse(body) as { replay: { list?: Array<{ launchedAt: number; mint: string; symbol: string; entryUsd: number; exit: string; heldMin: number; pnlPct: number; grossPct: number }> } };
      // Every trade of the rule as a spreadsheet: one row per launch, after and before costs.
      const rows = (out.replay.list ?? []).map((x) => [new Date(x.launchedAt).toISOString(), x.mint, csvCell(x.symbol), x.entryUsd, x.exit, x.heldMin, x.pnlPct, x.grossPct].join(","));
      res.writeHead(200, { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="zoo-lab-trades.csv"' });
      res.end(["launched_utc,mint,symbol,entry_cap_usd,exit,held_min,pnl_after_costs_pct,pnl_before_costs_pct", ...rows].join("\n") + "\n");
      return true;
    }
    return sendText(res, body);
  }
  if (req.method === "GET" && path === "/v1/lab/sample") {
    const body = await labAnswer(res, { fn: "sample", n: Number(url.searchParams.get("n") ?? 100) || 100 }, 0);
    if (body === null) return true;
    res.setHeader("cache-control", "no-store");
    return sendText(res, `{"coins":${body}}`);
  }
  if (req.method === "GET" && path === "/v1/lab/field") {
    // 100k+ launches and growing: built by the lab worker, compressed once per build off the event loop, sent compressed
    // when the client takes it.
    const text = await labAnswer(res, { fn: "field" }, 600);
    if (text === null) return true;
    if (fieldPacked?.body !== text) {
      const raw = Buffer.from(text);
      const [br, gz] = await Promise.all([brotliAsync(raw, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 5 } }), gzipAsync(raw, { level: 6 })]);
      fieldPacked = { body: text, raw, br, gz };
    }
    const packed = fieldPacked;
    const enc = String(req.headers["accept-encoding"] ?? "");
    const [body, encoding] = /\bbr\b/.test(enc) ? [packed.br, "br"] : /\bgzip\b/.test(enc) ? [packed.gz, "gzip"] : [packed.raw, null];
    res.writeHead(200, { "content-type": "application/json", "cache-control": "public, max-age=600", vary: "accept-encoding", ...(encoding ? { "content-encoding": encoding } : {}) });
    res.end(body);
    return true;
  }
  if (req.method === "GET" && path === "/v1/lab/backtest") {
    const q = url.searchParams;
    const num = (k: string, d: number, lo: number, hi: number) => {
      const v = Number(q.get(k));
      return Number.isFinite(v) && q.get(k) !== null ? Math.min(hi, Math.max(lo, v)) : d;
    };
    const tp = (q.get("tp") ?? "1.5:0.5,2:0.5").split(",").slice(0, 4).map((x) => x.split(":").map(Number)).filter(([x, part]) => x! > 1 && part! > 0).map(([x, part]) => ({ x: x!, part: Math.min(1, part!) }));
    const s = { ...DEFAULT_STRATEGY, rung: num("rung", 1, 0, 3), minP: num("minP", 0.1, 0, 1), entryMin: num("entry", 5, 1, 240), takeProfit: tp.length ? tp : DEFAULT_STRATEGY.takeProfit, stop: num("stop", 0.4, 0.05, 0.95), maxHoldMin: num("hold", 360, 5, 1440), trail: q.get("trail") !== null ? num("trail", 0, 0, 0.9) || undefined : DEFAULT_STRATEGY.trail, sizeSol: num("size", 0.5, 0.01, 50), feePct: num("fee", 1.25, 0, 5), tipSol: num("tip", 0.002, 0, 0.1) };
    const body = await labAnswer(res, { fn: "backtest", s }, 60);
    return body === null ? true : sendText(res, body);
  }
  // The odds' track record: what the odds at minute five said, bucketed, against what happened a day later.
  if (req.method === "GET" && path === "/v1/chain/odds-record") {
    const r = oddsRecord();
    res.setHeader("cache-control", "public, max-age=300");
    return r ? json(res, 200, r.summary()) : json(res, 404, { error: "the odds record is kept on north" });
  }
  // Search by ticker: the tape's live coins first, then the long memory's (90 days) for older ones.
  if (req.method === "GET" && path === "/v1/chain/search") {
    const q = (url.searchParams.get("q") ?? "").replace(/^\$/, "").trim().slice(0, 32);
    if (q.length < 1) return json(res, 200, { coins: [] });
    const live = tape.searchSymbol(q, 8);
    const seen = new Set(live.map((c) => c.mint));
    let older: Array<{ mint: string; symbol: string; name: string; createdAt: number }> = [];
    if (ctx.history && live.length < 8) {
      try {
        older = (ctx.history.db.prepare("SELECT mint, symbol, name, created_at AS createdAt FROM tokens WHERE symbol LIKE ? ORDER BY created_at DESC LIMIT 20").all(`${q.replace(/[%_]/g, "")}%`) as typeof older)
          .filter((c) => !seen.has(c.mint))
          .slice(0, 8 - live.length);
      } catch {
        /* no long memory on this node */
      }
    }
    res.setHeader("cache-control", "public, max-age=5");
    return json(res, 200, { solUsd: solUsd(), coins: [...live, ...older.map((c) => ({ ...c, createdAt: Number(c.createdAt), capSol: null, venue: null, buyers: 0 }))] });
  }
  // Sparklines for a list of coins (the radar's rows): the last three hours of minute closes, at most 60 points each.
  if (req.method === "GET" && path === "/v1/chain/sparks") {
    const mints = (url.searchParams.get("mints") ?? "").split(",").filter((m) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(m)).slice(0, 40);
    const since = Math.floor(Date.now() / 1000) - 3 * 3600;
    const out: Record<string, Array<[number, number]>> = {};
    for (const m of mints) {
      const b = (tape.barsOf(m) ?? []).filter((x) => x[0] >= since);
      if (!b.length) continue;
      const step = Math.max(1, Math.ceil(b.length / 60));
      const pts: Array<[number, number]> = [];
      for (let i = 0; i < b.length; i += step) pts.push([b[i]![0], Number(b[i]![4].toPrecision(4))]);
      const last = b[b.length - 1]!;
      if (pts[pts.length - 1]![0] !== last[0]) pts.push([last[0], Number(last[4].toPrecision(4))]);
      out[m] = pts;
    }
    res.setHeader("cache-control", "public, max-age=10");
    return json(res, 200, { unit: "SOL", sparks: out });
  }
  // A coin's minute candles of its cap in SOL, from every trade the stream saw: the x-ray chart's history.
  const bars = /^\/v1\/chain\/bars\/([1-9A-HJ-NP-Za-km-z]{32,44})$/.exec(path);
  if (req.method === "GET" && bars) {
    const list = tape.barsOf(bars[1]!);
    res.setHeader("cache-control", "no-store");
    if (!list) return json(res, 404, { error: "the stream does not hold this coin" });
    return json(res, 200, { mint: bars[1], unit: "SOL", solUsd: solUsd(), bars: list });
  }
  // A coin's last trades, newest first: who, which way, how much, the cap after, and what the tape knows of the wallet.
  // Kept while the coin trades; a coin quiet for half an hour has none.
  const trades = /^\/v1\/chain\/trades\/([1-9A-HJ-NP-Za-km-z]{32,44})$/.exec(path);
  if (req.method === "GET" && trades) {
    const list = tape.tradesOf(trades[1]!);
    res.setHeader("cache-control", "public, max-age=2");
    if (!list) return json(res, 404, { error: "the stream does not hold this coin" });
    return json(res, 200, { mint: trades[1], unit: "SOL", solUsd: solUsd(), trades: list });
  }
  // The same, live: the candles and the last trades once, then every priced trade as the stream applies it
  // (server-sent events). Sent at most every 200 ms per page: the latest price and the SOL since as `t`, the trades
  // themselves as `trades` (the last 30 of them), so a hot coin never floods a phone.
  const live = /^\/v1\/chain\/live\/([1-9A-HJ-NP-Za-km-z]{32,44})$/.exec(path);
  if (req.method === "GET" && live) {
    const mint = live[1]!;
    const list = tape.barsOf(mint);
    if (!list) return json(res, 404, { error: "the stream does not hold this coin" });
    if (tape.liveWatchers() >= LIVE_MAX) return json(res, 503, { error: "too many live charts open, retry shortly" });
    if (!claimStream(req)) return json(res, 429, { error: "too many live charts open from one address" });
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache, no-transform", connection: "keep-alive", "x-accel-buffering": "no" });
    res.write(`retry: 2000\nevent: bars\ndata: ${JSON.stringify({ unit: "SOL", solUsd: solUsd(), bars: list })}\n\n`);
    res.write(`event: trades\ndata: ${JSON.stringify({ first: true, trades: tape.tradesOf(mint) ?? [] })}\n\n`);
    let pending: { ts: number; cap: number; sol: number } | null = null;
    let fresh: TradeView[] = [];
    const off = tape.watchLive(mint, (p) => {
      pending = pending ? { ts: p.ts, cap: p.cap, sol: pending.sol + p.sol } : { ts: p.ts, cap: p.cap, sol: p.sol };
      fresh.push(p.trade);
      if (fresh.length > 60) fresh = fresh.slice(-30);
    });
    const flush = setInterval(() => {
      if (!pending) return;
      res.write(`event: t\ndata: ${JSON.stringify({ ts: pending.ts, cap: pending.cap, sol: pending.sol })}\n\n`);
      res.write(`event: trades\ndata: ${JSON.stringify({ trades: fresh.slice(-30).reverse() })}\n\n`);
      pending = null;
      fresh = [];
    }, 200);
    // A comment every 15 s keeps proxies from closing a quiet coin's stream.
    const beat = setInterval(() => res.write(`: ${Date.now()}\n\n`), 15_000);
    const close = () => {
      off();
      clearInterval(flush);
      clearInterval(beat);
    };
    req.on("close", close);
    res.on("error", close);
    return true;
  }
  // The live feed: pump.fun's new, soon and migrated boards with the known scams taken out (avoid never shown).
  if (req.method === "GET" && path === "/v1/chain/feed") {
    const now = Date.now();
    if (!cache.feedCache || now - cache.feedCache.at > 3_000) cache.feedCache = { at: now, body: feedBody(now, ctx.preferHistory) };
    res.setHeader("cache-control", "public, max-age=3");
    return json(res, 200, cache.feedCache.body);
  }
  // The same boards, live (server-sent events): `?sections=new,soon,migrated` (any of them, default all). Every row
  // carries its `section`; a board is sent when it changed, at most every 3 s, from the one cached build all readers share.
  if (req.method === "GET" && path === "/v1/chain/feed/live") {
    const asked = (url.searchParams.get("sections") ?? url.searchParams.get("section") ?? "").split(",").map((x) => x.trim()).filter(Boolean);
    const bad = asked.filter((x) => !FEED_SECTIONS.includes(x as (typeof FEED_SECTIONS)[number]));
    if (bad.length) return json(res, 400, { error: `unknown section ${bad.join(", ")}: use new, soon or migrated` });
    const want = (asked.length ? asked : [...FEED_SECTIONS]) as Array<(typeof FEED_SECTIONS)[number]>;
    if (feedWatchers >= FEED_LIVE_MAX) return json(res, 503, { error: "too many live feeds open, retry shortly" });
    if (!claimStream(req)) return json(res, 429, { error: "too many live streams open from one address" });
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache, no-transform", connection: "keep-alive", "x-accel-buffering": "no" });
    feedWatchers++;
    const last = new Map<string, string>();
    const push = () => {
      const now = Date.now();
      if (!cache.feedCache || now - cache.feedCache.at > 3_000) cache.feedCache = { at: now, body: feedBody(now, ctx.preferHistory) };
      const body = cache.feedCache.body as ReturnType<typeof feedBody>;
      for (const sec of want) {
        const rows = body[sec].map((r) => ({ section: sec, ...r }));
        const said = JSON.stringify(rows);
        if (last.get(sec) === said) continue;
        last.set(sec, said);
        res.write(`event: ${sec}\ndata: ${JSON.stringify({ section: sec, at: cache.feedCache.at, solUsd: body.solUsd, stream: body.stream, rows })}\n\n`);
      }
    };
    res.write("retry: 3000\n\n");
    push();
    const tick = setInterval(() => {
      try {
        push();
      } catch {
        // A build that throws once is tried again on the next tick; the stream stays open.
      }
    }, 3_000);
    const beat = setInterval(() => res.write(`: ${Date.now()}\n\n`), 15_000);
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      feedWatchers--;
      clearInterval(tick);
      clearInterval(beat);
    };
    req.on("close", close);
    res.on("error", close);
    return true;
  }
  // A launch's odds now, for a bot that wants them without the whole check: the minute-five odds, the odds from where
  // the curve stands (minutes 10 to 30) and, in `above`, each line over its cap now with the freshest read. Tape only.
  const oddsAt = /^\/v1\/chain\/odds\/([1-9A-HJ-NP-Za-km-z]{32,44})$/.exec(path);
  if (req.method === "GET" && oddsAt) {
    const mint = oddsAt[1]!;
    const t = tape.token(mint);
    res.setHeader("cache-control", "public, max-age=5");
    if (!t) return json(res, 404, { error: "the stream does not hold this coin: odds are read for pump.fun launches it saw" });
    const odds = liveOdds(mint);
    const capSol = capNowSol(mint, t.facts);
    const usd = solUsd();
    const ageMin = Math.round(((Date.now() - t.createdAt) / 60_000) * 10) / 10;
    if (!odds) return json(res, 404, { error: "no odds for this coin: too young to read, or not a pump.fun curve launch", mint, ageMin });
    return json(res, 200, {
      mint,
      symbol: t.symbol,
      section: sectionOf(t.facts),
      ageMin,
      capSol,
      capUsd: capSol !== null && usd ? Math.round(capSol * usd) : null,
      above: oddsAbove(odds, capSol, usd),
      odds,
      note: "Probabilities fitted on past launches, graded in public at zooaiagency.com/lab: not advice to buy.",
    });
  }
  if (req.method === "GET" && path === "/v1/chain/clean") {
    const wide = url.searchParams.get("wide") === "1";
    return json(res, 200, { keptMinutes: wide ? [15, 360] : [10, 180], launches: tape.clean(clampInt(url.searchParams.get("limit"), 20, 1, 50), Date.now(), wide) });
  }
  return false;
}

/** Moments, the pulse and the zoo token's swaps. */
export async function tapeRoutes(ctx: RouteContext, req: IncomingMessage, res: ServerResponse, url: URL, path: string): Promise<boolean> {
  if (req.method === "GET" && path === "/v1/chain/moments") {
    const q = url.searchParams;
    const pick = (k: string) => (q.get(k) ?? "").trim().slice(0, 64) || undefined;
    return json(res, 200, {
      keptHours: 48,
      moments: tape.momentsMatching({ symbol: pick("symbol"), mint: pick("mint"), kind: pick("kind"), limit: clampInt(q.get("limit"), 100, 1, 500) }).map((m) => {
        const image = socials.image(m.mint);
        if (!image) socials.want(m.mint);
        const venue = tape.venueOf(m.mint);
        return { ...m, ...(venue ? { venue } : {}), ...(image ? { image } : {}) };
      }),
    });
  }
  // Guard: the state of up to 20 coins, for whoever keeps watch over a trader's bag (the bot diffs it, see guard.ts).
  if (req.method === "GET" && path === "/v1/chain/guard") {
    const mints = [...new Set((url.searchParams.get("mints") ?? "").split(",").filter((m) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(m)))].slice(0, 20);
    const now = Date.now();
    return json(res, 200, { coins: mints.map((m) => guardStateOf(tape, m, now)).filter(Boolean) });
  }
  // What a wallet holds now, split into the coins the tape follows (Guard can watch those) and the rest.
  const guardWallet = /^\/v1\/chain\/guard\/wallet\/([1-9A-HJ-NP-Za-km-z]{32,44})$/.exec(path);
  if (req.method === "GET" && guardWallet) {
    const held = await walletHoldings(guardWallet[1]!);
    if (!held) return json(res, 503, { error: "could not read the wallet from the chain, try again in a minute" });
    const followed = held.filter((h) => tape.outline(h.mint)).map((h) => ({ ...h, symbol: tape.outline(h.mint)!.symbol }));
    return json(res, 200, { wallet: guardWallet[1], followed, other: held.length - followed.length });
  }
  if (req.method === "GET" && path === "/v1/chain/pulse") {
    const after = clampInt(url.searchParams.get("after"), 0, 0, Number.MAX_SAFE_INTEGER);
    const now = Date.now();
    return json(res, 200, { live: tape.live(now), perMinute: tape.perMinute(now), events: tape.pulseAfter(after) });
  }
  // Trades on the zoo's own token, for the buy bot.
  const swapsOf = /^\/v1\/chain\/swaps\/([1-9A-HJ-NP-Za-km-z]{32,44})$/.exec(path);
  if (req.method === "GET" && swapsOf) {
    const after = clampInt(url.searchParams.get("after"), 0, 0, Number.MAX_SAFE_INTEGER);
    return json(res, 200, { live: tape.live(), swaps: tape.followedAfter(swapsOf[1]!, after) });
  }
  return false;
}
