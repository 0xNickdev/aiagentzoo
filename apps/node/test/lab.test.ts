import assert from "node:assert/strict";
import { test } from "node:test";
import { Lab } from "../src/chain/lab.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backtest, calibration, DEFAULT_STRATEGY, field, fillBelow } from "../src/chain/lab-api.ts";
import { LabReader } from "../src/chain/lab-reader.ts";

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
  // The unlisted coin counts as a trade that hit its 40% stop, not as one that never happened.
  assert.equal(bt.trades, 2);
  assert.equal(bt.notListed, 1);
  const runTrade = backtest(lab, { ...DEFAULT_STRATEGY, rung: 0, minP: 0.5 }, (m) => m === "runner");
  assert.ok(runTrade.meanPct > 60 && runTrade.meanPct < 75, `half at 1.5x, half at 2x, less fees, tips and slippage: ${runTrade.meanPct}`);
  const deadTrade = backtest(lab, { ...DEFAULT_STRATEGY, rung: 0, minP: 0.5 }, (m) => m === "dead");
  assert.ok(deadTrade.meanPct < -40 && deadTrade.meanPct > -45, `the stop less costs: ${deadTrade.meanPct}`);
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
  assert.equal(calls.filter((u) => u.includes("/ohlcv/") && !u.includes("/pools/58oQ")).length, 2);
});

test("lab: each launch is priced at SOL's price at its minute five, not on the day it was queued", async () => {
  const born = 1_800_000_000_000;
  const t0 = born / 1000;
  const f = (async (u: string) => {
    if (!u.includes("/pools/58oQ")) return new Response("{}", { status: 404 });
    // five-minute SOL candles closing at 60 + minutes / 60 dollars, newest first
    const before = Number(new URL(u).searchParams.get("before_timestamp"));
    const list: number[][] = [];
    for (let t = Math.floor((before - 1) / 300) * 300; list.length < 1000; t -= 300) list.push([t, 0, 0, 0, 60 + (t - t0) / 3600, 1]);
    return Response.json({ data: { attributes: { ohlcv_list: list } } });
  }) as unknown as typeof fetch;
  const lab = new Lab(":memory:", "k", f);
  lab.queue({ mint: "a", symbol: "A", createdAt: born, p: [0.1], cap5Sol: 100, buyers5: 50, solUsd: 99 });
  lab.queue({ mint: "b", symbol: "B", createdAt: born + 10 * 3_600_000, p: [0.1], cap5Sol: 100, buyers5: 50, solUsd: 99 });
  assert.equal(await lab.solAtLaunch(), 2);
  const px = Object.fromEntries((lab.db.prepare("SELECT mint, sol_usd, sol_at_launch FROM lab_coins").all() as Array<{ mint: string; sol_usd: number; sol_at_launch: number }>).map((r) => [r.mint, [r.sol_usd, r.sol_at_launch]]));
  assert.deepEqual(px.a, [60.08, 1]); // the candle from minute 5 to 10
  assert.deepEqual(px.b, [70.08, 1]);
  assert.equal(await lab.solAtLaunch(), 0); // set once
});

test("lab: the screener keeps launches by odds, volume, verdict, dev and ticker, and replays them before and after costs", async () => {
  const { screen } = await import("../src/chain/lab-api.ts");
  const lab = new Lab(":memory:", "k", (async () => new Response("{}", { status: 404 })) as typeof fetch);
  const born = 1_800_000_000_000;
  const t0 = born / 1000;
  const add = (mint: string, symbol: string, p1: number, peak: number) => {
    lab.queue({ mint, symbol, createdAt: born, p: [0.5, p1, 0.1, 0.01], cap5Sol: 100, buyers5: 50, solUsd: 100 });
    lab.db.prepare("UPDATE lab_coins SET status = 'read', peak_usd = ? WHERE mint = ?").run(peak, mint);
  };
  add("good", "GOOD", 0.3, 40_000);
  add("loud", "LOUD", 0.3, 10_000);
  add("farm1", "FARM", 0.01, 1_000);
  for (let i = 2; i <= 5; i++) add(`farm${i}`, "FARM", 0.01, 1_000);
  lab.mark({ mint: "good", min: 5, verdict: "caution", creatorFeesSol: 0.8, solIn: 120, solOut: 90, buyers: 60, reasons: [] });
  lab.mark({ mint: "loud", min: 5, verdict: "avoid", creatorFeesSol: 0.1, solIn: 10, solOut: 5, buyers: 20, reasons: ["this creator dumped 9 of their 10 launches in 48 hours"] });
  lab.mark({ mint: "ignored", min: 3, verdict: "avoid" });
  const ins = lab.db.prepare("INSERT INTO lab_candles (mint, t, o, h, l, c, v) VALUES (?, ?, ?, ?, ?, ?, ?)");
  [[300, 10_000], [360, 16_000], [420, 25_000]].forEach(([dt, c]) => ins.run("good", t0 + dt!, c!, c!, c! * 0.98, c!, 1));
  const s = { ...DEFAULT_STRATEGY, rung: 1 };
  const all = screen(lab, { rung: 1, minP: 0, minVolSol: 0, notAvoid: false, noSerial: false, noClones: false }, s);
  assert.equal(all.kept, 7);
  assert.equal(all.withMinuteFive, 2);
  const tight = screen(lab, { rung: 1, minP: 0.1, minVolSol: 100, notAvoid: true, noSerial: true, noClones: true }, s);
  assert.equal(tight.kept, 1);
  assert.equal(tight.lines[1]!.kept, 1); // GOOD passed 300 SOL ($30k at $100)
  assert.equal(tight.replay.trades, 1);
  assert.ok(tight.replay.beforeCosts!.meanPct > tight.replay.meanPct, "costs come off");
  assert.equal(screen(lab, { rung: 1, minP: 0, minVolSol: 0, notAvoid: false, noSerial: false, noClones: true }, s).kept, 2);
  assert.equal(screen(lab, { rung: 1, minP: 0, minVolSol: 0, notAvoid: false, noSerial: true, noClones: false }, s).kept, 6);
  // The crowd filter keeps only launches the crowd signal fired on; a read that did not fire is kept out too.
  lab.crowd("good", { early: 90, experienced: 80, losers: 70 }, true);
  lab.crowd(all.kept > 1 ? (lab.db.prepare("SELECT mint FROM lab_coins WHERE mint != 'good' LIMIT 1").get() as { mint: string }).mint : "x", { early: 9, experienced: 4, losers: 1 }, false);
  const crowd = screen(lab, { rung: 1, minP: 0, minVolSol: 0, notAvoid: false, noSerial: false, noClones: false, crowd: true }, s);
  assert.equal(crowd.kept, 1);
  assert.equal(crowd.withCrowd, 2);
  assert.equal(crowd.replay.trades, 1);
});

test("lab: a timeout sells at the close when the hold ends, and a trailing stop sells under the highest high", () => {
  const lab = new Lab(":memory:", "k", (async () => new Response("{}", { status: 404 })) as typeof fetch);
  const born = 1_800_000_000_000;
  const t0 = born / 1000;
  lab.queue({ mint: "m", symbol: "M", createdAt: born, p: [0.5, 0.5, 0.5, 0.5], cap5Sol: 100, buyers5: 50, solUsd: 100 });
  lab.db.prepare("UPDATE lab_coins SET status = 'read', peak_usd = 20000 WHERE mint = 'm'").run();
  const ins = lab.db.prepare("INSERT INTO lab_candles (mint, t, o, h, l, c, v) VALUES (?, ?, ?, ?, ?, ?, ?)");
  // entry 10k at minute 5; 13k at minute 10; 18k high at 20; falls to 12k by 40; 3k at the end of the day
  ins.run("m", t0 + 300, 10_000, 10_000, 10_000, 10_000, 1);
  ins.run("m", t0 + 600, 13_000, 13_000, 12_900, 13_000, 1);
  ins.run("m", t0 + 1200, 18_000, 18_000, 17_500, 17_800, 1);
  ins.run("m", t0 + 2400, 12_000, 12_100, 12_000, 12_000, 1);
  ins.run("m", t0 + 80_000, 3_000, 3_000, 3_000, 3_000, 1);
  const base = { ...DEFAULT_STRATEGY, rung: 0, minP: 0.1, takeProfit: [{ x: 5, part: 1 }], stop: 0.9, feePct: 0, sizeSol: 0.001 };
  // Held 10 minutes: sold at minute 10's close (1.3x), not at the day's last candle (0.3x).
  const short = backtest(lab, { ...base, maxHoldMin: 5 });
  assert.ok(Math.abs(short.beforeCosts!.meanPct - 30) < 0.5, `timeout at the hold: ${short.beforeCosts!.meanPct}`);
  // A 25% trailing stop: the high is 18k, the level 13.5k; the next candle opens at 12k, under it, so it sells at the
  // open (12k, +20%), not at the level it jumped past.
  const trailed = backtest(lab, { ...base, maxHoldMin: 1440, trail: 0.25 });
  assert.equal(trailed.exits["trailing stop"], 1);
  assert.ok(Math.abs(trailed.beforeCosts!.meanPct - 20) < 0.5, `trailing: ${trailed.beforeCosts!.meanPct}`);
});

test("lab: a stop fills at the open on a gap, at the close when the candle dumps through it, at the stop on a wick", () => {
  assert.equal(fillBelow(9_000, { o: 7_000, c: 6_500 }), 7_000, "opened under the stop");
  assert.equal(fillBelow(9_000, { o: 10_000, c: 2_000 }), 2_000, "one sell took it through: the close");
  assert.equal(fillBelow(9_000, { o: 10_000, c: 9_500 }), 9_000, "a wick that came back fills at the stop");
});

test("lab: the trade distribution counts every trade once, by how it ended", async () => {
  const { DIST_EDGES } = await import("../src/chain/lab-api.ts");
  assert.deepEqual(DIST_EDGES, [-100, -75, -50, -25, 0, 25, 50, 100, 200]);
});

test("lab: the full list returns every trade, and a ticker never becomes a spreadsheet formula", async () => {
  const { csvCell } = await import("../src/routes/chain.ts");
  assert.equal(csvCell("=HYPERLINK(\"x\")"), `"'=HYPERLINK(""x"")"`);
  assert.equal(csvCell("PEPE"), `"PEPE"`);
  const lab = new Lab(":memory:", "k", (async () => new Response("{}", { status: 404 })) as typeof fetch);
  const born = 1_800_000_000_000;
  lab.queue({ mint: "m", symbol: "M", createdAt: born, p: [0.5, 0.5, 0.5, 0.5], cap5Sol: 100, buyers5: 50, solUsd: 100 });
  lab.db.prepare("UPDATE lab_coins SET status = 'read', peak_usd = 20000 WHERE mint = 'm'").run();
  const ins = lab.db.prepare("INSERT INTO lab_candles (mint, t, o, h, l, c, v) VALUES (?, ?, ?, ?, ?, ?, ?)");
  ins.run("m", born / 1000 + 300, 10_000, 10_000, 10_000, 10_000, 1);
  ins.run("m", born / 1000 + 600, 13_000, 13_000, 12_900, 13_000, 1);
  const b = backtest(lab, { ...DEFAULT_STRATEGY, rung: 0, minP: 0.1 }, () => true, { list: true });
  assert.equal(b.list!.length, b.trades);
  assert.equal(b.list![0]!.launchedAt, born);
  assert.equal(backtest(lab, { ...DEFAULT_STRATEGY, rung: 0, minP: 0.1 }).list, undefined, "only when asked");
  assert.equal(b.dist.net.reduce((a, c) => a + c, 0), b.trades, "every trade in one band");
});

test("lab: the replay says how each UTC day of launches did on its own", async () => {
  const lab = new Lab(":memory:", "k", (async () => new Response("{}", { status: 404 })) as typeof fetch);
  const ins = lab.db.prepare("INSERT INTO lab_candles (mint, t, o, h, l, c, v) VALUES (?, ?, ?, ?, ?, ?, ?)");
  for (const [mint, born] of [["a", Date.parse("2026-12-01T10:00:00Z")], ["b", Date.parse("2026-12-02T10:00:00Z")]] as const) {
    lab.queue({ mint, symbol: mint, createdAt: born, p: [0.5, 0.5, 0.5, 0.5], cap5Sol: 100, buyers5: 50, solUsd: 100 });
    lab.db.prepare("UPDATE lab_coins SET status = 'read', peak_usd = 20000 WHERE mint = ?").run(mint);
    ins.run(mint, born / 1000 + 300, 10_000, 10_000, 10_000, 10_000, 1);
    ins.run(mint, born / 1000 + 600, 13_000, 16_000, 12_900, 13_000, 1);
  }
  const b = backtest(lab, { ...DEFAULT_STRATEGY, rung: 0, minP: 0.1 });
  assert.deepEqual(b.byDay.map((d) => [d.day, d.trades]), [["2026-12-01", 1], ["2026-12-02", 1]]);
});

test("lab reader: the worker answers what the main thread would, keeps the answer, and a sample is drawn fresh", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lab-reader-"));
  const path = join(dir, "lab.db");
  const lab = new Lab(path, "k", (async () => new Response("{}", { status: 404 })) as typeof fetch);
  const born = 1_800_000_000_000;
  lab.queue({ mint: "runner", symbol: "RUN", createdAt: born, p: [0.6, 0.4, 0.2, 0.05], cap5Sol: 100, buyers5: 50, solUsd: 100 });
  lab.queue({ mint: "dead", symbol: "DED", createdAt: born + 1000, p: [0.1, 0.05, 0.01, 0], cap5Sol: 40, buyers5: 5, solUsd: 100 });
  lab.db.prepare("UPDATE lab_coins SET status = 'read', peak_usd = 25000 WHERE mint = 'runner'").run();
  lab.db.prepare("UPDATE lab_coins SET status = 'missing' WHERE mint = 'dead'").run();
  const reader = new LabReader(path);
  try {
    const cal = JSON.parse(await reader.ask({ fn: "calibration" }));
    assert.deepEqual(cal, JSON.parse(JSON.stringify(calibration(lab))));
    assert.equal(cal.since, born);
    // Kept: a coin graded after the first answer shows only after ten minutes.
    lab.db.prepare("UPDATE lab_coins SET status = 'missing' WHERE mint = 'runner'").run();
    assert.equal(JSON.parse(await reader.ask({ fn: "calibration" })).listed, cal.listed);
    assert.deepEqual(JSON.parse(await reader.ask({ fn: "field" })), JSON.parse(JSON.stringify(field(lab))));
    assert.equal(JSON.parse(await reader.ask({ fn: "sample", n: 5 })).length, 2);
  } finally {
    await reader.close();
    lab.db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
