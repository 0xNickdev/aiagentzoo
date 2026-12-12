/**
 * The lab's reads on their own thread: calibration, the field, the screener and the backtest walk every graded launch
 * (100k+ rows, millions of candles) and took 10 to 25 s each on the main thread, where every x-ray and feed request on
 * the node waited behind them. Here they run on a read-only connection to lab.db (WAL), and only the finished JSON goes
 * back.
 */
import { DatabaseSync } from "node:sqlite";
import { parentPort, workerData } from "node:worker_threads";
import { backtest, calibration, field, sample, screen, type LabRead } from "./lab-api.ts";
import type { LabAsk } from "./lab-reader.ts";

const port = parentPort!;
const db = new DatabaseSync((workerData as { path: string }).path, { readOnly: true });
db.exec("PRAGMA busy_timeout = 30000;");
const lab: LabRead = {
  db,
  counts() {
    const out: Record<string, number> = {};
    for (const r of db.prepare("SELECT status, count(*) AS n FROM lab_coins GROUP BY status").all() as Array<{ status: string; n: number }>) out[r.status] = Number(r.n);
    return out;
  },
};

function run(a: LabAsk): unknown {
  switch (a.fn) {
    case "calibration":
      return calibration(lab);
    case "field":
      return field(lab);
    case "sample":
      return sample(lab, a.n);
    case "screen":
      return screen(lab, a.f, a.s, a.opts);
    case "backtest":
      return backtest(lab, a.s);
  }
}

port.on("message", (m: { id: number; ask: LabAsk }) => {
  try {
    port.postMessage({ id: m.id, body: JSON.stringify(run(m.ask)) });
  } catch (error) {
    port.postMessage({ id: m.id, error: (error as Error).message });
  }
});
