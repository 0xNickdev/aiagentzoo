import { Worker } from "node:worker_threads";
import type { HistoryStore, HistoryTotals } from "./history.ts";

/**
 * Hands the feed's creator-totals reads to history-totals-worker.ts. The feed build never waits: a wallet not kept yet
 * shows its two days on the tape, and its long-memory counts appear on a build a moment later. Asks are batched and
 * one batch is out at a time; a wallet already asked is not asked again until its answer lands.
 */
export function readTotalsOffThread(history: HistoryStore, path: string, log: (m: string) => void = () => {}): () => Promise<number> {
  const asked = new Set<string>();
  let queue: string[] = [];
  let busy = false;
  let worker: Worker | null = null;
  const spawn = () => {
    const w = new Worker(new URL("./history-totals-worker.ts", import.meta.url), { workerData: { path }, execArgv: process.execArgv });
    w.unref();
    w.on("message", (m: { wallet?: string; v?: HistoryTotals | null; error?: string; done?: boolean }) => {
      if (m.done) {
        busy = false;
        send();
        return;
      }
      if (!m.wallet) return;
      asked.delete(m.wallet);
      if (m.error === undefined) history.keepTotals(m.wallet, m.v ?? null);
    });
    const lost = (e: Error) => {
      if (worker !== w) return;
      log(`creator totals worker stopped: ${e.message}; reading on the main thread`);
      worker = null;
      history.totalsAsk = null;
    };
    w.on("error", lost);
    w.on("exit", (code) => code && lost(new Error(`exit ${code}`)));
    return w;
  };
  const send = () => {
    if (busy || !queue.length || !worker) return;
    busy = true;
    const batch = queue.slice(0, 50);
    queue = queue.slice(50);
    worker.postMessage({ wallets: batch });
  };
  worker = spawn();
  history.totalsAsk = (wallet) => {
    if (asked.has(wallet) || asked.size > 5_000) return;
    asked.add(wallet);
    queue.push(wallet);
    send();
  };
  return async () => {
    history.totalsAsk = null;
    const w = worker;
    worker = null;
    if (w) await w.terminate();
    return asked.size;
  };
}
