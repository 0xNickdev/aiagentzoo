import { Worker } from "node:worker_threads";
import type { V2History } from "./radar-v2.ts";

/** The main thread's side of radar-v2-worker.ts: one history read per 20-minute pick candidate, answered off-thread. */
export class V2HistoryReader {
  private worker: Worker | null = null;
  private seq = 0;
  private readonly waiting = new Map<number, { ok: (h: V2History | null) => void; fail: (e: Error) => void; timer: NodeJS.Timeout }>();
  private readonly path: string;

  constructor(path: string) {
    this.path = path;
  }

  history = (mint: string, now: number): Promise<V2History | null> => {
    const w = this.spawn();
    const id = ++this.seq;
    return new Promise((ok, fail) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        fail(new Error("history read took too long"));
      }, 60_000);
      this.waiting.set(id, { ok, fail, timer });
      w.postMessage({ id, mint, now });
    });
  };

  private spawn(): Worker {
    if (this.worker) return this.worker;
    const w = new Worker(new URL("./radar-v2-worker.ts", import.meta.url), { workerData: { path: this.path }, execArgv: process.execArgv });
    w.unref();
    w.on("message", (m: { id: number; h?: V2History | null; error?: string }) => {
      const h = this.waiting.get(m.id);
      if (!h) return;
      this.waiting.delete(m.id);
      clearTimeout(h.timer);
      if (m.error === undefined) h.ok(m.h ?? null);
      else h.fail(new Error(m.error));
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
    w.on("exit", (code) => lost(new Error(`radar v2 worker stopped (${code})`)));
    this.worker = w;
    return w;
  }

  async close(): Promise<void> {
    const w = this.worker;
    this.worker = null;
    if (w) await w.terminate();
  }
}
