import assert from "node:assert/strict";
import { test } from "node:test";
import { Lab } from "../src/chain/lab.ts";
import { backtest, calibration, DEFAULT_STRATEGY, field } from "../src/chain/lab-api.ts";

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
  assert.equal(rung1.misses.likedButFailed.length, 2); // both missed the $30k line
  assert.equal(rung1.misses.likedButFailed[0]!.launches, 1);
  assert.equal(rung0.misses.doubtedButPassed[0]!.symbol, "RUN");
  assert.equal(rung0.misses.likedButFailed[0]!.listed, false);
  const f = field(lab);
  assert.equal(f.coins.length, 2);
  const run = f.coins.find((c) => c[0] === "runner")!;
  assert.deepEqual(run.slice(1), ["RUN", 0.6, 0.4, 0.2, 0.05, 250, 1, 1]); // peak 25k at $100 = 250 SOL, listed, weight 1
  const again = backtest(lab, { ...DEFAULT_STRATEGY, rung: 0, minP: 0.5 });
  assert.equal(again.meanPct, bt.meanPct); // steps are not spent between runs
});

test("lab: a coin that fills a whole page of minutes is read back to its launch", async () => {
  const born = 1_800_000_000_000;
  const t0 = born / 1000;
  const calls: string[] = [];
  const f = (async (u: string) => {
    calls.push(u);
    if (u.includes("/tokens/")) return Response.json({ data: [{ attributes: { address: "POOL", fdv_usd: "1000", base_token_price_usd: "0.000001" } }] });
    const before = Number(new URL(u).searchParams.get("before_timestamp"));
    // minute candles every minute of the day, newest first, at most 1,000 before `before`
    const list: number[][] = [];
    for (let t = before - 60; t >= t0 && list.length < 1000; t -= 60) list.push([t, 1, 2, 0.5, 1, 10]);
    return Response.json({ data: { attributes: { ohlcv_list: list } } });
  }) as unknown as typeof fetch;
  const lab = new Lab(":memory:", "k", f);
  lab.queue({ mint: "busy", symbol: "BUSY", createdAt: born, p: [0.1, 0.1, 0.1, 0.1], cap5Sol: 100, buyers5: 50, solUsd: 100 });
  await lab.read(born + 25 * 3_600_000);
  const first = lab.db.prepare("SELECT min(t) AS t, count(*) AS n FROM lab_candles").get() as { t: number; n: number };
  assert.equal(first.t, t0); // not 440 minutes late
  assert.equal(first.n, 1440);
  assert.equal(calls.filter((u) => u.includes("/ohlcv/")).length, 2);
});
