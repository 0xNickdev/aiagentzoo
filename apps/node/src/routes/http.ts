import { isIP } from "node:net";
import type { IncomingMessage, ServerResponse } from "node:http";
import { timingSafeEqual } from "node:crypto";

export const SOLANA_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
/** A token or wallet on Solana, base58. A 0x address is answered 410 before any route sees it (see goneRoutes). */
const ADDR = "([1-9A-HJ-NP-Za-km-z]{32,44})";
export const route = (pattern: string) => new RegExp(`^${pattern.replace("ADDR", ADDR)}$`);
export const ROUTE = {
  chainToken: route("/v1/chain/token/ADDR"),
  check: route("/v1/check/ADDR"),
  xray: route("/v1/xray/ADDR"),
  creator: route("/v1/chain/creator/ADDR"),
  walletHistory: route("/v1/wallet/ADDR/history"),
  sniper: route("/v1/chain/sniper/ADDR"),
  wallet: route("/v1/wallet/ADDR"),
  bundle: route("/v1/chain/bundle/ADDR"),
  x402: route("/v1/x402/(xray|check)/ADDR"),
};
/** Solana addresses are case-sensitive and stay as they are; kept as a seam for the routes that call it. */
export const norm = (address: string) => address;

const MAX_BODY = 256 * 1024;

/**
 * A sibling node on the private network (the bot on canyon asking north): no proxy in between, so no forwarding
 * headers, and a private source address. Anything from the internet comes through the platform's proxy with them.
 */
export function fromPeer(req: IncomingMessage): boolean {
  if (req.headers["x-forwarded-for"] || req.headers["x-real-ip"]) return false;
  const ip = (req.socket.remoteAddress ?? "").replace(/^::ffff:/, "");
  return /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.|::1$|f[cd][0-9a-f]{2}:)/i.test(ip);
}

/** The address that connected to our proxy: Caddy writes it into X-Forwarded-For, replacing whatever the client sent. */
export function connectorIp(req: IncomingMessage): string {
  const hops = String(req.headers["x-forwarded-for"] ?? "").split(",").map((h) => h.trim()).filter(Boolean);
  return hops[hops.length - 1] || req.socket.remoteAddress || "unknown";
}

/** True when the request says it came through Vercel's rewrite of zooaiagency.com/api/*. Anyone can say so: see clientIp. */
export const viaVercel = (req: IncomingMessage): boolean => !!req.headers["x-vercel-id"];

/**
 * The caller's IP for rate limiting. Vercel's rewrite overwrites X-Real-IP with the visitor's address and marks itself
 * with X-Vercel-Id, so that pair is believed; on a direct call X-Real-IP is the client's own words and is ignored (it
 * used to win, and a fresh value per request was a fresh rate limit). A forged pair is bounded by the per-connector
 * gate in server.ts.
 */
export function clientIp(req: IncomingMessage): string {
  const real = String(req.headers["x-real-ip"] ?? "").trim();
  if (real && isIP(real) && viaVercel(req)) return real;
  return connectorIp(req);
}

/** Live streams open at once from one address (SSE): enough for many tabs, not enough to take every slot. */
export const MAX_OPEN_PER_IP = 20;
const openPerIp = new Map<string, number>();
/** Counts a long-lived response against its caller, released when it closes; false when the caller has too many open. */
export function claimStream(req: IncomingMessage): boolean {
  if (fromPeer(req)) return true;
  const ip = clientIp(req);
  const n = openPerIp.get(ip) ?? 0;
  if (n >= MAX_OPEN_PER_IP) return false;
  openPerIp.set(ip, n + 1);
  req.once("close", () => {
    const k = (openPerIp.get(ip) ?? 1) - 1;
    if (k > 0) openPerIp.set(ip, k);
    else openPerIp.delete(ip);
  });
  return true;
}

export function authorized(req: IncomingMessage, token: string | undefined): boolean {
  if (!token) return false;
  const given = Buffer.from(String(req.headers.authorization ?? "").replace(/^Bearer\s+/i, ""));
  const expected = Buffer.from(token);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export function readJson(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new Error("body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"));
      } catch {
        reject(new Error("invalid JSON"));
      }
    });
    req.on("error", reject);
  });
}

export function clampInt(value: string | null, fallback: number, min: number, max: number): number {
  const n = Number.parseInt(value ?? "", 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

/** Writes a JSON answer. Returns true so a route can answer and report the request handled in one `return`. */
export function json(res: ServerResponse, status: number, body: unknown): true {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
  return true;
}

export function end(res: ServerResponse, status: number): void {
  res.writeHead(status);
  res.end();
}
