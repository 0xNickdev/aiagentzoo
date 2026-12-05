import assert from "node:assert/strict";
import { test } from "node:test";
import { fromHere, layered } from "../src/chain/odds.ts";
import { PumpTape } from "../src/chain/pump.ts";

test("odds: the volume layer raises odds with minute-five volume, leaves small launches to the raw odds' order", () => {
  // More SOL traded by minute five, higher odds on every line.
  for (let k = 0; k < 4; k++) {
    const lo = layered(0.05, k, 10, 50);
    const hi = layered(0.05, k, 300, 50);
    assert.ok(hi > lo, `line ${k}: ${hi} > ${lo}`);
  }
  // Higher raw odds stay higher at the same volume.
  assert.ok(layered(0.3, 1, 100, 50) > layered(0.03, 1, 100, 50));
  // A launch under ten buyers is read without volume, as the lab saw it.
  assert.equal(layered(0.05, 1, 5, 3), layered(0.05, 1, 500, 3));
  // Bounded.
  const p = layered(0.99, 0, 1e6, 500);
  assert.ok(p > 0 && p < 1);
});

test("odds: the curve layer gives the fit's numbers, passed lines read passed, and stays inside minutes 10 to 30", () => {
  // Rows of the fit (scripts/model/odds_curve.py check vectors) with the fit's own predictions per line.
  const rows = [
    { shown: [0.126538, 0.046646, 0.006266, 0.001886], minute: 10, capSol: 30.964909784190567, cap5Sol: 30.70964705302109, highSol: 114.15628759173569, quietMin: 4.516666666666667, minutesTraded: 6, recent5: 1, p: [0.005987218845295483, 0.0024797950509892796, 0.00036959031187862426, 0.00022587811115598757] },
    { shown: [0.006099, 0.002365, 0.001508, 0.001328], minute: 10, capSol: 86.89151012693974, cap5Sol: 86.89151012693974, highSol: 95.93583072812773, quietMin: 9.883333333333333, minutesTraded: 1, recent5: 0, p: [0.030129017866526213, 0.01089007565240856, 0.006848265449478856, 0.0018561146846307033] },
    { shown: [0.435656, 0.23255, 0.136292, 0.032859], minute: 15, capSol: 190.6419930825372, cap5Sol: 192.85168248577293, highSol: 192.410737823984, quietMin: 0.03333333333333333, minutesTraded: 13, recent5: 3, p: [0.8924120681307784, 0.5283274061533859, 0.37304198007235456, 0.1394406722479105] },
  ];
  for (const r of rows) {
    const h = fromHere(r.shown, r)!;
    assert.ok(h, "inside the fitted range");
    let below = 1;
    h.lines.forEach((l, k) => {
      if (r.highSol >= l.capSol) {
        assert.equal(l.passed, true);
        assert.equal(l.p, 1);
        return;
      }
      // The fit's number (rounded to 0.1%), never above the line below it.
      assert.ok(Math.abs(l.p - Math.min(below, r.p[k]!)) < 0.0006, `line ${l.capSol}: ${l.p} vs ${r.p[k]}`);
      below = l.p;
    });
  }
  // Outside the fit: minute 5 is minute five's odds, past 30 it is not extrapolated, a quiet or dead coin is not read.
  const base = { ...rows[2]! };
  assert.equal(fromHere(base.shown, { ...base, minute: 6 }), null);
  assert.equal(fromHere(base.shown, { ...base, minute: 45 }), null);
  assert.equal(fromHere(base.shown, { ...base, quietMin: 12 }), null);
  assert.equal(fromHere(base.shown, { ...base, capSol: 25 }), null);
  // Far off its high reads lower than at its high, the same coin otherwise.
  const atHigh = fromHere(base.shown, { ...base, highSol: base.capSol })!.lines[1]!.p;
  const offHigh = fromHere(base.shown, { ...base, highSol: base.capSol * 1.4 })!.lines[1]!.p;
  assert.ok(offHigh < atHigh, `${offHigh} < ${atHigh}`);
});

test("odds: the tape reads the curve from closed minute candles only", () => {
  const tape = new PumpTape();
  const mint = "Curve1111111111111111111111111111111111pump";
  const dev = "CurveDev11111111111111111111111111111111111";
  const t0 = Math.floor(Date.now() / 60_000) * 60_000 - 20 * 60_000;
  tape.apply({ kind: "create", name: "c", symbol: "C", mint, creator: dev, ts: t0 }, t0);
  // A buy every two minutes, the curve climbing.
  for (let i = 0; i < 10; i++) tape.apply({ kind: "trade", mint, sol: 1, tokens: 1e6, isBuy: true, user: `${"B".repeat(40)}${String(i).padStart(3, "0")}`, ts: t0 + i * 120_000 + 5_000, curveSol: 5 + i * 5 }, t0 + i * 120_000 + 5_000);
  const now = t0 + 19 * 60_000 + 30_000;
  const c = tape.curveNow(mint, now)!;
  assert.ok(c, "read");
  assert.equal(Math.round(c.minute * 2) / 2, 19.5);
  assert.equal(c.minutesTraded, 10);
  // The last trade at minute 18 closed at minute 19: a minute and a half ago.
  assert.ok(Math.abs(c.quietMin - 0.5) < 1e-9, String(c.quietMin));
  assert.ok(c.capSol > c.cap5Sol && c.highSol >= c.capSol);
});
