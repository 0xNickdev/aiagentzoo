import assert from "node:assert/strict";
import { test } from "node:test";
import { Lab } from "../src/chain/lab.ts";
import { backtest, calibration, DEFAULT_STRATEGY } from "../src/chain/lab-api.ts";

test("lab: calibration counts unlisted coins as misses, backtest takes profit in steps and pays costs", () => {
  const lab = new Lab(":memory:", "k", (async () => new Response("{}", { status: 404 })) as typeof fetch);
  const born = 1_800_000_000_000;
  const t0 = born / 1000;
  lab.queue({ mint: "runner", symbol: "RUN", createdAt: born, p: [0.6, 0.4, 0.2, 0.05], cap5Sol: 100, buyers5: 50, solUsd: 100 });
  lab.queue({ mint: "dead", symbol: "DED", createdAt: born, p: [0.6, 0.4, 0.2, 0.05], cap5Sol: 100, buyers5: 50, solUsd: 100 });
  const ins = lab.db.prepare("INSERT INTO lab_candles (mint, t, o, h, l, c, v) VALUES (?, ?, ?, ?, ?, ?, ?)");
  // runner: enters at 10k (minute 5), climbs to 25k
  [[300, 10_000], [360, 16_000], [420, 25_000]].forEach(([dt, c]) => ins.run("runner", t0 + dt!, c!, c!, c! * 0.98, c!, 1));
  lab.db.prepare("UPDATE lab_coins SET status = 'read', peak_usd = 25000 WHERE mint = 'runner'").run();
  lab.db.prepare("UPDATE lab_coins SET status = 'missing' WHERE mint = 'dead'").run();
  const cal = calibration(lab);
  const rung1 = cal.rungs[1]!; // 300 SOL = $30k at $100: runner peaked at 25k, so no hit
  assert.equal(rung1.bins[0]!.actual, 0);
  const rung0 = cal.rungs[0]!; // 85 SOL = $8.5k: runner passed, dead did not -> 50%
  assert.equal(rung0.bins[0]!.actual, 0.5);
  const bt = backtest(lab, { ...DEFAULT_STRATEGY, rung: 0, minP: 0.5 });
  assert.equal(bt.trades, 1); // the unlisted coin had nothing to buy into
  assert.ok(bt.meanPct > 60 && bt.meanPct < 75, `half at 1.5x, half at 2x, less fees and slippage: ${bt.meanPct}`);
  const again = backtest(lab, { ...DEFAULT_STRATEGY, rung: 0, minP: 0.5 });
  assert.equal(again.meanPct, bt.meanPct); // steps are not spent between runs
});
