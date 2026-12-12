/**
 * The zoo watching itself: a silent chain stream, a node that is down, a page people use that errors or answers slowly
 * (the feed, an x-ray, the lab, the site), and a node whose event loop froze (stalls.ts, read from /health). Each
 * problem is announced once when it starts and once when it ends, to the operators' chats. A /health that answers is
 * not enough: on 12 Dec the lab page gave a 500 and x-rays waited 20 s while /health said ok.
 */

/** The user agent of the watchdog's page checks, so the nodes leave them out of usage counts. */
export const WATCHDOG_UA = "zoo-watchdog";

export const STREAM_SILENT_MS = 5 * 60_000;
export const NODE_FAILS_TO_ALERT = 3;
/** A page fails twice in a row (four minutes) before anyone is woken: one slow answer is noise. */
export const PROBE_FAILS_TO_ALERT = 2;
/** A frozen event loop this long is worth a message; shorter ones stay in the node's log. */
export const STALL_ALERT_MS = 3_000;

type Problem = "stream" | `node:${string}` | `probe:${string}` | `stall:${string}`;

/** One check of a page: its status (0 when it did not answer) and how long it took. */
export interface ProbeResult {
  status: number;
  ms: number;
}

/** What a node's /health says about its event loop over the last ten minutes. */
export interface StallSummary {
  count: number;
  worstMs: number;
  worstOpen: string[];
}

export class Watchdog {
  private readonly open = new Map<Problem, number>();
  private readonly nodeFails = new Map<string, number>();
  private readonly probeFails = new Map<string, number>();

  /** The chain stream's status as north reports it, or null when north did not answer. */
  onStream(status: { live?: boolean; connected?: boolean; lastEventAt?: number } | null, now = Date.now()): string[] {
    if (!status) return [];
    const quietMs = status.lastEventAt ? now - status.lastEventAt : Number.POSITIVE_INFINITY;
    if (status.connected && quietMs < STREAM_SILENT_MS) return this.close("stream", now, "The chain stream is flowing again");
    if (this.open.has("stream")) return [];
    this.open.set("stream", now);
    const mins = Number.isFinite(quietMs) ? `${Math.round(quietMs / 60_000)} min` : "ever";
    return [`🔴 The pump.fun stream on north is silent: no event for ${mins}${status.connected ? "" : ", disconnected"}. New launches are not being seen.`];
  }

  /** A peer node's health check. */
  onNode(name: string, ok: boolean, now = Date.now()): string[] {
    if (ok) {
      this.nodeFails.set(name, 0);
      return this.close(`node:${name}`, now, `${name} is back up`);
    }
    const fails = (this.nodeFails.get(name) ?? 0) + 1;
    this.nodeFails.set(name, fails);
    if (fails >= NODE_FAILS_TO_ALERT && !this.open.has(`node:${name}`)) {
      this.open.set(`node:${name}`, now);
      return [`🔴 ${name} is not answering (${fails} checks in a row).`];
    }
    return [];
  }

  /** A page people use: an error or an answer slower than `slowMs` is a fail. */
  onProbe(name: string, r: ProbeResult, slowMs: number, now = Date.now()): string[] {
    const bad = r.status === 0 ? "no answer" : r.status >= 400 ? `HTTP ${r.status}` : r.ms > slowMs ? `${(r.ms / 1000).toFixed(1)} s (over ${slowMs / 1000} s)` : null;
    if (!bad) {
      this.probeFails.set(name, 0);
      return this.close(`probe:${name}`, now, `${name} is fine again (${(r.ms / 1000).toFixed(1)} s)`);
    }
    const fails = (this.probeFails.get(name) ?? 0) + 1;
    this.probeFails.set(name, fails);
    if (fails >= PROBE_FAILS_TO_ALERT && !this.open.has(`probe:${name}`)) {
      this.open.set(`probe:${name}`, now);
      return [`🔴 ${name}: ${bad}, ${fails} checks in a row.`];
    }
    return [];
  }

  /** A node's event loop over the last ten minutes: a freeze of STALL_ALERT_MS or more, said once until it is quiet. */
  onStalls(node: string, s: StallSummary | null | undefined, now = Date.now()): string[] {
    if (!s) return [];
    if (s.worstMs < STALL_ALERT_MS) return this.close(`stall:${node}`, now, `${node} has not frozen for ten minutes`);
    if (this.open.has(`stall:${node}`)) return [];
    this.open.set(`stall:${node}`, now);
    const what = s.worstOpen.length ? `, while: ${s.worstOpen.join(", ")}` : ", with no request open (a timer or the stream)";
    return [`🟠 ${node} froze for ${(s.worstMs / 1000).toFixed(1)} s${what}. ${s.count} freeze(s) over half a second in ten minutes; every request on it waited.`];
  }

  private close(problem: Problem, now: number, text: string): string[] {
    const since = this.open.get(problem);
    if (since === undefined) return [];
    this.open.delete(problem);
    return [`🟢 ${text}, after ${Math.max(1, Math.round((now - since) / 60_000))} min.`];
  }
}

/** Runs the watchdog on this node: north's stream and the peers' health. */
export function startWatchdog(opts: {
  token: string;
  chats: number[];
  northUrl?: string;
  peers: Array<{ name: string; url: string }>;
  /** Pages people use, checked from outside; a url function picks its target each time (an x-ray of a live coin). */
  probes?: Array<{ name: string; url: string | (() => Promise<string | null>); slowMs: number }>;
  log?: (m: string) => void;
  fetchFn?: typeof fetch;
}): () => void {
  const f = opts.fetchFn ?? fetch;
  const log = opts.log ?? console.log;
  const dog = new Watchdog();
  const send = (texts: string[]) => {
    for (const text of texts) {
      log(`[watchdog] ${text.split("\n")[0]}`);
      for (const chat of opts.chats) {
        void f(`https://api.telegram.org/bot${opts.token}/sendMessage`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ chat_id: chat, text, disable_web_page_preview: true }),
          signal: AbortSignal.timeout(15_000),
        }).catch(() => undefined);
      }
    }
  };
  const get = async <T>(url: string): Promise<T | null> => {
    try {
      const r = await f(url, { signal: AbortSignal.timeout(10_000) });
      return r.ok ? ((await r.json()) as T) : null;
    } catch {
      return null;
    }
  };
  const probe = async (url: string): Promise<ProbeResult> => {
    const t = Date.now();
    try {
      const r = await f(url, { headers: { "user-agent": WATCHDOG_UA }, signal: AbortSignal.timeout(60_000) });
      await r.arrayBuffer();
      return { status: r.status, ms: Date.now() - t };
    } catch {
      return { status: 0, ms: Date.now() - t };
    }
  };
  const tick = async () => {
    if (opts.northUrl) send(dog.onStream(await get(`${opts.northUrl}/v1/chain`)));
    for (const p of opts.peers) {
      const h = await get<{ stalls?: StallSummary }>(`${p.url}/health`);
      send(dog.onNode(p.name, h !== null));
      send(dog.onStalls(p.name, h?.stalls));
    }
    for (const p of opts.probes ?? []) {
      const url = typeof p.url === "string" ? p.url : await p.url().catch(() => null);
      if (url) send(dog.onProbe(p.name, await probe(url), p.slowMs));
    }
  };
  const timer = setInterval(() => void tick(), 2 * 60_000);
  timer.unref?.();
  log(`[watchdog] watching, alerts to ${opts.chats.length} chat(s)`);
  return () => clearInterval(timer);
}
