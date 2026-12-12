/** Builds the public radar ledger on its own thread: the whole signal file is parsed, megabytes of JSON lines. */
import { parentPort, workerData } from "node:worker_threads";
import { buildLedger } from "./radar-ledger.ts";

const port = parentPort!;
port.on("message", (m: { id: number }) => {
  try {
    port.postMessage({ id: m.id, body: JSON.stringify(buildLedger((workerData as { file: string }).file)) });
  } catch (error) {
    port.postMessage({ id: m.id, error: (error as Error).message });
  }
});
