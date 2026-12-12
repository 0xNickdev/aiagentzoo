/**
 * The hourly cabal build on its own thread (startCabals with dbPath): its own connection to history.db (WAL), the same
 * build as before, and only "done" goes back; the main thread reads the result from the cabals tables.
 */
import { DatabaseSync } from "node:sqlite";
import { parentPort, workerData } from "node:worker_threads";
import { CabalIndex } from "./cabals.ts";

const port = parentPort!;
const db = new DatabaseSync((workerData as { dbPath: string }).dbPath);
// The busy timeout first: the main thread may hold the write lock.
db.exec("PRAGMA busy_timeout = 30000;");
const index = new CabalIndex(db);

port.on("message", () => {
  index
    .build(Date.now(), (m) => port.postMessage({ t: "log", m }))
    .then((n) => port.postMessage({ t: "done", n }))
    .catch((e: Error) => port.postMessage({ t: "failed", m: e.message ?? String(e) }));
});
