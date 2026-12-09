// The chain relay: reads pump.fun, LaunchLab, Meteora and PumpSwap from the Yellowstone stream on a server the stream
// reaches at full speed, parses every transaction into the tape's events and hands them to north as lines of JSON.
// The stream gave a cloud container a tenth of pump.fun; from a plain server it gives all of it.
//
//   SHYFT_GRPC_TOKEN=... ZOO_RELAY_TOKEN=... node scripts/relay.ts
//   GET /events?after=<seq>   Authorization: Bearer <ZOO_RELAY_TOKEN>   one JSON line per event, kept open
//   GET /health               how far it got, for a person or a watchdog
import { randomUUID } from "node:crypto";
import { createServer, type ServerResponse } from "node:http";
import { type PumpEvent, startPumpStream, type StreamSink } from "../src/chain/pump.ts";
import { followQuotePool } from "../src/chain/quotes.ts";

const TOKEN = process.env.ZOO_RELAY_TOKEN;
const GRPC_TOKEN = process.env.SHYFT_GRPC_TOKEN;
if (!TOKEN || !GRPC_TOKEN) throw new Error("set ZOO_RELAY_TOKEN and SHYFT_GRPC_TOKEN");
const PORT = Number(process.env.PORT ?? 8797);
/** About ten minutes of events at a busy 400 a second: enough for north to pick up after a deploy. */
const KEEP = 250_000;
/** The most a reader is sent to catch up on connecting: about a minute and a half of a busy stream. */
const BACKLOG = 30_000;

const epoch = randomUUID();
let seq = 0;
let ring: string[] = [];
let lastAt = 0;
const clients = new Set<ServerResponse>();

function send(res: ServerResponse, line: string) {
  // A reader that stopped reading is dropped, not buffered without end.
  if (res.writableLength > 64 << 20) {
    res.destroy();
    clients.delete(res);
    return;
  }
  res.write(line);
}

const sink: StreamSink = {
  connected: false,
  apply(ev: PumpEvent, _now?: number, tx?: string, slot?: number) {
    seq += 1;
    lastAt = Date.now();
    const line = `${JSON.stringify([seq, ev, tx ?? null, slot ?? null])}\n`;
    ring.push(line);
    if (ring.length > KEEP * 1.2) ring = ring.slice(-KEEP);
    for (const c of clients) send(c, line);
  },
  poolAddresses: () => [],
  prune: () => {},
};

await startPumpStream(sink, { url: process.env.SHYFT_GRPC_URL ?? "https://grpc.eu.shyft.to", token: GRPC_TOKEN, allPools: true, log: (m) => console.log(`[relay] ${m}`) });

createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://relay");
  if (url.pathname === "/health") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ live: sink.connected && Date.now() - lastAt < 60_000, seq, lastEventSecAgo: Math.round((Date.now() - lastAt) / 1000), readers: clients.size }));
    return;
  }
  // North asks the relay to follow a Raydium or DAMM pool it started tracking on its own (a coin read on demand).
  if (url.pathname === "/follow" && req.method === "POST") {
    if (req.headers.authorization !== `Bearer ${TOKEN}`) {
      res.writeHead(401).end();
      return;
    }
    let body = "";
    req.on("data", (c: Buffer) => {
      body += c;
      if (body.length > 1 << 20) req.destroy();
    });
    req.on("end", () => {
      let n = 0;
      try {
        const asked = JSON.parse(body) as { pools?: unknown; damm?: unknown; quotes?: unknown };
        const isKey = (x: unknown): x is string => typeof x === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(x);
        // Pools against another token than SOL (WBTC, USDC): their trades are read in SOL at that token's price.
        if (asked.quotes && typeof asked.quotes === "object")
          for (const [pool, quote] of Object.entries(asked.quotes).slice(0, 2_000)) if (isKey(pool) && isKey(quote)) followQuotePool(pool, quote);
        // Raydium pools, and DAMM v2 pools (a Meteora curve's graduation), which go on a lane of their own.
        for (const [list, venue] of [[asked.pools, undefined], [asked.damm, "damm"]] as const) {
          for (const p of Array.isArray(list) ? list.slice(0, 20_000) : []) {
            if (typeof p !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(p)) continue;
            sink.followRaydium?.(p, Date.now(), venue);
            n += 1;
          }
        }
      } catch {
        /* nothing followed */
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ followed: n }));
    });
    return;
  }
  if (url.pathname !== "/events") {
    res.writeHead(404).end();
    return;
  }
  if (req.headers.authorization !== `Bearer ${TOKEN}`) {
    res.writeHead(401).end();
    return;
  }
  const after = Number(url.searchParams.get("after") ?? 0) || 0;
  res.writeHead(200, { "content-type": "application/x-ndjson", "cache-control": "no-store" });
  res.write(`${JSON.stringify({ hello: epoch })}\n`);
  // What the reader missed while it was away. A reader that starts over (after=0) gets the last BACKLOG events; one
  // that says where it stopped (north after a restart) gets the whole gap the ring still holds, written at the pace the
  // socket drains so it is never dropped for a full buffer. Live events keep landing in the ring meanwhile and are
  // sent by the same loop; the reader joins the live set the moment it has caught up.
  let gone = false;
  req.on("close", () => {
    gone = true;
    clients.delete(res);
  });
  const oldest = () => seq - ring.length + 1;
  let next = after > 0 && after + 1 >= oldest() ? after + 1 : Math.max(oldest(), seq - BACKLOG + 1);
  void (async () => {
    while (!gone && next <= seq) {
      if (next < oldest()) next = oldest();
      const ok = res.write(ring[next - oldest()]!);
      next++;
      if (!ok) await new Promise<void>((r) => res.once("drain", () => r()));
    }
    if (!gone) clients.add(res);
  })();
}).listen(PORT, () => console.log(`[relay] listening on :${PORT}`));

// An empty line every 15 s keeps proxies from closing a quiet connection.
setInterval(() => {
  for (const c of clients) send(c, "\n");
}, 15_000).unref();
