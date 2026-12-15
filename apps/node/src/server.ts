import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { StallWatch } from "./stalls.ts";
import { createRouteContext, type RouteContext, type ServerOptions } from "./routes/context.ts";
import { clientIp, connectorIp, end, fromPeer, json, viaVercel } from "./routes/http.ts";
import { RateGate } from "./chain/check.ts";

/** Paths that cost RPC credits, upstream calls or CPU each time (see the gate in createServer). */
const HEAVY = /^\/v1\/(chain\/holders\/|chain\/bundle\/|chain\/gt\/|chain\/search$|lab\/screen$|lab\/backtest$|check\/key$|watchlist$|humans\/answer$|visitor\/wake\/|x402\/)/;
/** Of those, the ones whose GET is a cheap read: only their writes count. */
const HEAVY_POST_ONLY = /^\/v1\/watchlist$/;
const url0 = (req: IncomingMessage) => (req.url ?? "/").split("?")[0]!;
import { x402Routes } from "./routes/x402.ts";
import { mcpRoutes } from "./routes/mcp.ts";
import { goneRoutes, logRoutes, nodeRoutes } from "./routes/misc.ts";
import { boardRoutes } from "./routes/boards.ts";
import { agentRoutes } from "./routes/agents.ts";
import { eventRoutes, guestListRoutes, guestRoutes } from "./routes/guests.ts";
import { cabalRoutes, chainBoardRoutes, chainReadRoutes, tapeRoutes } from "./routes/chain.ts";
import { checkRoutes } from "./routes/check.ts";
import { walletRoutes } from "./routes/wallets.ts";
import { callRoutes } from "./routes/calls.ts";
import { poolRoutes } from "./routes/pools.ts";
import { claimsRoutes } from "./routes/claims.ts";
import { radarRoutes } from "./routes/radar.ts";
import { tgRoutes } from "./routes/tg.ts";
import { guestWardenRoutes, wardenRoutes } from "./routes/warden.ts";

export type { ServerOptions, VisitorPolicy } from "./routes/context.ts";

type Route = (ctx: RouteContext, req: IncomingMessage, res: ServerResponse, url: URL, path: string) => Promise<boolean>;

/** Every route group in the order the node tries them; the first that handles a request answers it. */
const ROUTES: Route[] = [
  goneRoutes,
  mcpRoutes,
  x402Routes,
  callRoutes,
  poolRoutes,
  claimsRoutes,
  radarRoutes,
  nodeRoutes,
  boardRoutes,
  agentRoutes,
  logRoutes,
  guestListRoutes,
  chainReadRoutes,
  checkRoutes,
  cabalRoutes,
  walletRoutes,
  chainBoardRoutes,
  tgRoutes,
  tapeRoutes,
  guestRoutes,
  guestWardenRoutes,
  eventRoutes,
  wardenRoutes,
];

export function createNodeServer(options: ServerOptions) {
  const ctx = createRouteContext(options, () => server.address());
  const { enclosure, corsOrigin, streams, usage } = ctx;
  enclosure.log.subscribe((entry) => {
    const frame = `id: ${entry.seq}\nevent: entry\ndata: ${JSON.stringify(entry)}\n\n`;
    for (const res of streams) res.write(frame);
  });

  const heartbeat = setInterval(() => {
    for (const res of streams) res.write(": ping\n\n");
  }, 20_000);
  heartbeat.unref();

  setInterval(() => void usage.flush(), 60_000).unref();

  const relayGate = new RateGate(6_000);
  const heavyGate = new RateGate(120);
  // Every request is counted open until it closes, so a stall names what was running (stalls.ts).
  const stalls = new StallWatch((m) => console.log(m)).start();
  // Memory every 10 minutes: north froze for seconds once the heap grew past the container's limit and went to swap
  // (15 Dec, ~24 h after a restart). The trend says what grows; /health carries the last reading for the watchdog.
  const mb = (n: number) => Math.round(n / 1048576);
  const memNow = () => {
    const m = process.memoryUsage();
    return { rssMb: mb(m.rss), heapMb: mb(m.heapUsed), heapTotalMb: mb(m.heapTotal), externalMb: mb(m.external), buffersMb: mb(m.arrayBuffers) };
  };
  setInterval(() => {
    const m = memNow();
    console.log(`[mem] rss ${m.rssMb} MB, heap ${m.heapMb}/${m.heapTotalMb} MB, external ${m.externalMb} MB, buffers ${m.buffersMb} MB`);
  }, 10 * 60_000).unref();
  const server = createServer(async (req, res) => {
    res.once("close", stalls.begin(req.method ?? "GET", (req.url ?? "/").split("?")[0]!));
    res.setHeader("access-control-allow-origin", corsOrigin);
    res.setHeader("access-control-allow-headers", "content-type, authorization, solana-client, payment-signature, x-guardian");
    res.setHeader("access-control-expose-headers", "payment-required, payment-response, x-report-sha256, x402-charged");
    res.setHeader("access-control-allow-methods", "GET, POST, OPTIONS");
    if (req.method === "OPTIONS") return end(res, 204);
    // Requests that say they came through Vercel are rate limited on the visitor's address (clientIp); this bounds how
    // much one connection that only claims to be Vercel can send, whatever addresses it names.
    if (viaVercel(req) && relayGate.take(connectorIp(req)) > 0) return void json(res, 429, { error: "slow down" });
    // Routes that spend RPC credits, upstream API calls or real CPU per request, and had no limit of their own: one shared
    // budget per caller. Sibling nodes are not counted.
    if (HEAVY.test(url0(req)) && (req.method !== "GET" || !HEAVY_POST_ONLY.test(url0(req))) && !fromPeer(req) && heavyGate.take(clientIp(req)) > 0)
      return void json(res, 429, { error: "slow down: 120 of these a minute" });

    const url = new URL(req.url ?? "/", "http://node");
    const path = url.pathname;
    try {
      if (req.method === "GET" && path === "/health") return void json(res, 200, { ok: true, stalls: stalls.summary(), mem: memNow() });

      for (const route of ROUTES) if (await route(ctx, req, res, url, path)) return;

      return void json(res, 404, { error: "not found" });
    } catch (error) {
      // A malformed body is the caller's mistake; anything else is ours, and its details stay in the log.
      const message = (error as Error).message;
      if (message === "invalid JSON" || message === "body too large") return void json(res, 400, { error: message });
      console.error(`[server] ${req.method} ${path}: ${(error as Error).stack ?? message}`);
      if (!res.headersSent) return void json(res, 500, { error: "internal error" });
      res.end();
    }
  });

  server.on("close", () => {
    clearInterval(heartbeat);
    stalls.stop();
    for (const res of streams) res.end();
  });
  return server;
}
