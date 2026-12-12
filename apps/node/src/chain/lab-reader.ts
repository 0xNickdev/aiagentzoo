import { Worker } from "node:worker_threads";
import type { Screen, Strategy } from "./lab-api.ts";

/**
 * The main thread's side of the lab worker (lab-worker.ts): asks go to the worker, answers are kept for ten minutes (the
 * lab grades a few hundred launches an hour, so an answer that old is still true), and an answer past that is served
 * once more while a fresh one is built, so no visitor waits on the walk after the first. The same ask twice at once is
 * built once.
 */
export type LabAsk =
  | { fn: "calibration" }
  | { fn: "field" }
  | { fn: "sample"; n: number }
  | { fn: "screen"; f: Screen; s: Strategy; opts: { list?: boolean } }
  | { fn: "backtest"; s: Strategy };

const FRESH_MS = 10 * 60_000;
const KEEP = 300;
const TIMEOUT_MS = 120_000;

export class LabReader {
  private worker: Worker | null = null;
  private seq = 0;
  private readonly waiting = new Map<number, { ok: (body: string) => void; fail: (e: Error) => void; timer: NodeJS.Timeout }>();
  private readonly kept = new Map<string, { at: number; body: string }>();
  private readonly building = new Map<string, Promise<string>>();

  private readonly path: string;

  constructor(path: string) {
    this.path = path;
  }

  /** The answer as JSON text. A random sample is never kept: each ask is a new draw. */
  ask(a: LabAsk): Promise<string> {
    if (a.fn === "sample") return this.build(a);
    const key = JSON.stringify(a);
    const had = this.kept.get(key);
    if (had && Date.now() - had.at < FRESH_MS) return Promise.resolve(had.body);
    const fresh = this.building.get(key) ?? this.refresh(key, a);
    if (had) {
      fresh.catch(() => {});
      return Promise.resolve(had.body);
    }
    return fresh;
  }

  private refresh(key: string, a: LabAsk): Promise<string> {
    const p = this.build(a)
      .then((body) => {
        this.kept.delete(key);
        this.kept.set(key, { at: Date.now(), body });
        while (this.kept.size > KEEP) this.kept.delete(this.kept.keys().next().value!);
        return body;
      })
      .finally(() => this.building.delete(key));
    this.building.set(key, p);
    return p;
  }

  private build(a: LabAsk): Promise<string> {
    const w = this.spawn();
    const id = ++this.seq;
    return new Promise<string>((ok, fail) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        fail(new Error("the lab took too long"));
      }, TIMEOUT_MS);
      this.waiting.set(id, { ok, fail, timer });
      w.postMessage({ id, ask: a });
    });
  }

  private spawn(): Worker {
    if (this.worker) return this.worker;
    // Same flags as this process: type stripping for the .ts entry included.
    const w = new Worker(new URL("./lab-worker.ts", import.meta.url), { workerData: { path: this.path }, execArgv: process.execArgv });
    w.unref();
    w.on("message", (m: { id: number; body?: string; error?: string }) => {
      const h = this.waiting.get(m.id);
      if (!h) return;
      this.waiting.delete(m.id);
      clearTimeout(h.timer);
      if (m.body !== undefined) h.ok(m.body);
      else h.fail(new Error(m.error ?? "the lab failed"));
    });
    const lost = (e: Error) => {
      if (this.worker !== w) return;
      this.worker = null;
      for (const [id, h] of this.waiting) {
        clearTimeout(h.timer);
        h.fail(e);
        this.waiting.delete(id);
      }
    };
    w.on("error", lost);
    w.on("exit", (code) => lost(new Error(`the lab worker stopped (${code})`)));
    this.worker = w;
    return w;
  }

  async close(): Promise<void> {
    const w = this.worker;
    this.worker = null;
    if (w) await w.terminate();
  }
}

let shared: LabReader | null = null;
export const setLabReader = (r: LabReader | null) => {
  shared = r;
};
export const labReader = () => shared;
