/**
 * Radar v2's long-memory reads on their own thread, with a read-only connection to history.db (WAL): the counts of a
 * coin's early buyers walk every launch each wallet was in, and a bot's are tens of thousands.
 */
import { DatabaseSync } from "node:sqlite";
import { parentPort, workerData } from "node:worker_threads";
import { RadarV2 } from "./radar-v2.ts";

const port = parentPort!;
const db = new DatabaseSync((workerData as { path: string }).path, { readOnly: true });
db.exec("PRAGMA busy_timeout = 30000;");
const v2 = new RadarV2(null, db, () => null);

port.on("message", (m: { id: number; mint: string; now: number }) => {
  try {
    port.postMessage({ id: m.id, h: v2.history(m.mint, m.now) });
  } catch (error) {
    port.postMessage({ id: m.id, error: (error as Error).message });
  }
});
