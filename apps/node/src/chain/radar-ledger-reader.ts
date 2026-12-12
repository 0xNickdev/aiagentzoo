import { Worker } from "node:worker_threads";

/**
 * The main thread's side of radar-ledger-worker.ts: the ledger is rebuilt at most every five minutes, and an older one
 * is served while the next is built, so only the first visitor after a restart waits.
 */
const FRESH_MS = 5 * 60_000;

export class LedgerReader {
  private kept: { at: number; body: string } | null = null;
  private building: Promise<string> | null = null;
  private readonly file: string;

  constructor(file: string) {
    this.file = file;
  }

  get(): Promise<string> {
    if (this.kept && Date.now() - this.kept.at < FRESH_MS) return Promise.resolve(this.kept.body);
    const fresh = (this.building ??= this.build().finally(() => (this.building = null)));
    if (this.kept) {
      fresh.catch(() => {});
      return Promise.resolve(this.kept.body);
    }
    return fresh;
  }

  /** One worker a build, gone after: a build every five minutes at most does not need one kept alive. */
  private build(): Promise<string> {
    return new Promise((ok, fail) => {
      const w = new Worker(new URL("./radar-ledger-worker.ts", import.meta.url), { workerData: { file: this.file }, execArgv: process.execArgv });
      const timer = setTimeout(() => {
        void w.terminate();
        fail(new Error("the ledger took too long"));
      }, 60_000);
      w.once("message", (m: { body?: string; error?: string }) => {
        clearTimeout(timer);
        void w.terminate();
        if (m.body === undefined) return fail(new Error(m.error ?? "the ledger failed"));
        this.kept = { at: Date.now(), body: m.body };
        ok(m.body);
      });
      w.once("error", (e) => {
        clearTimeout(timer);
        fail(e);
      });
      w.postMessage({ id: 1 });
    });
  }
}
