/** Creator totals for the feed, read on their own thread: a serial creator's are tens of thousands of rows. */
import { parentPort, workerData } from "node:worker_threads";
import { HistoryStore } from "./history.ts";

const port = parentPort!;
const h = new HistoryStore((workerData as { path: string }).path);
port.on("message", (m: { wallets: string[] }) => {
  for (const wallet of m.wallets) {
    try {
      port.postMessage({ wallet, v: h.creatorTotalsRead(wallet) });
    } catch (error) {
      port.postMessage({ wallet, error: (error as Error).message });
    }
  }
  port.postMessage({ done: true });
});
