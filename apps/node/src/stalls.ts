/**
 * The node watching its own event loop: a timer that should fire every 100 ms and fires late means something held the
 * thread (a synchronous walk over a big table, a huge JSON). Each stall over half a second is logged with the requests
 * that were open at the time, one of which held it, and the last ones are kept for /health so the watchdog can say
 * which node froze and on what.
 */
import { PerformanceObserver, performance } from "node:perf_hooks";

export const STALL_TICK_MS = 100;
export const STALL_LOG_MS = 500;
export const STALL_KEEP_MS = 10 * 60_000;

export interface Stall {
  at: number;
  ms: number;
  /** Requests open while the thread was held, as "GET /v1/lab/screen" (addresses as :id). */
  open: string[];
}

/** A route as one name: long base58 or hex segments (mints, wallets, signatures) are folded, the query is dropped. */
export const routeOf = (method: string, path: string) => `${method} ${path.replace(/\/[1-9A-HJ-NP-Za-km-z]{24,}|\/0x[0-9a-fA-F]{20,}/g, "/:id")}`;

/** Background work by name, with when it ran: a stall with no request open says which of these held the thread. */
const works: Array<{ label: string; from: number; to: number }> = [];

/** Runs `fn` under a name the stall log can give when nothing else was open (a feed build, a radar refresh). */
export function track<T>(label: string, fn: () => T): T {
  const from = Date.now();
  try {
    return fn();
  } finally {
    noteWork(label, from);
  }
}

/** Records work that began at `from` and ends now; only what took a few ms is kept, so busy callers cost nothing. */
export function noteWork(label: string, from: number): void {
  const to = Date.now();
  if (to - from < 5) return;
  works.push({ label, from, to });
  if (works.length > 2_000) works.splice(0, works.length - 2_000);
}

/**
 * Every setInterval gets a name: the file and line that set it. A stall with no request open then says which timer
 * held the thread, instead of "a timer or the stream" (north, 29 Dec: 113 of 160 stalls said only that).
 */
let timersNamed = false;
export function nameTimers(): void {
  if (timersNamed) return;
  timersNamed = true;
  const plain = globalThis.setInterval;
  const named = ((fn: (...a: unknown[]) => unknown, ms?: number, ...args: unknown[]) => {
    if (typeof fn !== "function") return plain(fn, ms, ...args);
    const at = /(?:src|scripts)\/[\w/.-]+:\d+/.exec(new Error().stack?.split("\n")[2] ?? "")?.[0] ?? "a timer";
    const label = `timer ${at.replace(/^src\//, "")}`;
    return plain((...a: unknown[]) => track(label, () => fn(...a)), ms, ...args);
  }) as typeof setInterval;
  globalThis.setInterval = Object.assign(named, plain);
  // setImmediate and setTimeout too, with what runs after them: a loop that awaits a breath between pieces does its
  // work in the continuation, which the timer that started it never sees (30 Dec: 28 of 46 stalls still unnamed).
  // Every own property comes along, the promisify symbol included, so util.promisify(setTimeout) still waits.
  const keep = <T extends object>(wrapped: T, plain: object): T => Object.defineProperties(wrapped, Object.getOwnPropertyDescriptors(plain));
  globalThis.setImmediate = keep(tailed(globalThis.setImmediate, "immediate"), globalThis.setImmediate);
  globalThis.setTimeout = keep(tailed(globalThis.setTimeout, "timeout"), globalThis.setTimeout);
}

/** Where the caller of a scheduling function sits, read off a short stack. */
function callSite(kind: string): string {
  const limit = Error.stackTraceLimit;
  Error.stackTraceLimit = 4;
  const stack = new Error().stack;
  Error.stackTraceLimit = limit;
  const at = /(?:src|scripts)\/[\w/.-]+:\d+/.exec(stack?.split("\n")[3] ?? "")?.[0];
  return at ? `${kind} ${at.replace(/^src\//, "")}` : "";
}

/** A scheduler whose callbacks are timed with the promise continuations they set off, under the caller's file and line. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function tailed<T extends (fn: any, ...rest: any[]) => any>(plain: T, kind: string): T {
  return ((fn: unknown, ...rest: unknown[]) => {
    if (typeof fn !== "function") return plain(fn, ...rest);
    const label = callSite(kind);
    // Node's own and the libraries' calls keep no name and cost nothing more.
    if (!label) return plain(fn, ...rest);
    return plain((...a: unknown[]) => {
      const from = Date.now();
      try {
        return (fn as (...x: unknown[]) => unknown)(...a);
      } finally {
        queueMicrotask(() => noteWork(label, from));
      }
    }, ...rest);
  }) as T;
}

/**
 * Garbage collection pauses, so a stall with nothing open can say it was the collector: north keeps over a gigabyte
 * of live objects and a full collection of that holds the thread like any long walk does.
 */
const gcs: Array<{ from: number; ms: number }> = [];
let gcWatched = false;
function watchGc() {
  if (gcWatched) return;
  gcWatched = true;
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        if (e.duration < 20) continue;
        gcs.push({ from: performance.timeOrigin + e.startTime, ms: e.duration });
        if (gcs.length > 200) gcs.splice(0, gcs.length - 200);
      }
    }).observe({ entryTypes: ["gc"] });
  } catch {
    // No gc entries on this runtime: stalls are logged without them.
  }
}

export class StallWatch {
  private readonly openReqs = new Map<number, { route: string; at: number }>();
  private seq = 0;
  private stalls: Stall[] = [];
  private timer: NodeJS.Timeout | null = null;
  private last = Date.now();
  private readonly log: (m: string) => void;

  constructor(log: (m: string) => void = console.log) {
    this.log = log;
  }

  start(): this {
    watchGc();
    nameTimers();
    this.last = Date.now();
    this.timer = setInterval(() => this.tick(Date.now()), STALL_TICK_MS);
    this.timer.unref();
    return this;
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** A request opened; call the returned function when it ends. */
  begin(method: string, path: string): () => void {
    const id = ++this.seq;
    this.openReqs.set(id, { route: routeOf(method, path), at: Date.now() });
    return () => void this.openReqs.delete(id);
  }

  /** One timer tick (exposed for tests): a tick later than due by more than STALL_LOG_MS is a stall. */
  tick(now: number): Stall | null {
    const late = now - this.last - STALL_TICK_MS;
    this.last = now;
    this.stalls = this.stalls.filter((s) => now - s.at < STALL_KEEP_MS);
    if (late < STALL_LOG_MS) return null;
    // Live streams stay open for hours and hold nothing: only requests opened in the last minute are named.
    const since = now - late - STALL_TICK_MS;
    // Summed by name: forty stream chunks of 50 ms each hold the thread like one of 2 s.
    const sums = new Map<string, number>();
    for (const w of works) if (w.to >= since) sums.set(w.label.replace(/^stream \d+ events$/, "stream"), (sums.get(w.label.replace(/^stream \d+ events$/, "stream")) ?? 0) + w.to - w.from);
    const ran = [...sums].filter(([, ms]) => ms >= 100).sort((a, b) => b[1] - a[1]).map(([label, ms]) => `${label} ${ms} ms`);
    const gc = Math.round(gcs.filter((g) => g.from + g.ms >= since && g.from <= now).reduce((a, g) => a + g.ms, 0));
    if (gc >= 50) ran.push(`gc ${gc} ms`);
    const open = [...new Set([...ran, ...[...this.openReqs.values()].filter((r) => now - r.at < 60_000).map((r) => r.route)])].slice(0, 6);
    const s = { at: now, ms: late, open };
    this.stalls.push(s);
    if (this.stalls.length > 50) this.stalls.shift();
    this.log(`[stall] event loop held ${late} ms; open: ${open.length ? open.join(", ") : "no request (a timer or the stream)"}`);
    return s;
  }

  /** The last ten minutes, for /health: how many stalls, the worst, and what was open during it. */
  summary(now = Date.now()): { count: number; worstMs: number; worstOpen: string[]; worstAt: number | null } {
    const recent = this.stalls.filter((s) => now - s.at < STALL_KEEP_MS);
    const worst = recent.reduce<Stall | null>((a, s) => (!a || s.ms > a.ms ? s : a), null);
    return { count: recent.length, worstMs: worst?.ms ?? 0, worstOpen: worst?.open ?? [], worstAt: worst?.at ?? null };
  }
}
