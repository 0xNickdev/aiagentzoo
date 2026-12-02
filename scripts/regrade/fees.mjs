// Does the creator fee at minute five tell us anything our odds do not? Joins minute-5 marks (chain-marks.jsonl)
// with the Odds Lab's CoinGecko outcomes (lab.db) and compares pass rates by fee, inside each odds band.
//   docker exec -i zoo-north node --input-type=module - /data/chain-marks.jsonl /data/lab.db < scripts/regrade/fees.mjs
import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";

const [marksPath, labPath] = process.argv.slice(2);
const db = new DatabaseSync(labPath, { readOnly: true });
const lab = new Map();
for (const r of db.prepare("SELECT mint, p, sol_usd, peak_usd, buyers5, cap5_sol FROM lab_coins WHERE status IN ('read','missing')").all()) lab.set(r.mint, r);
const fee = new Map();
for await (const line of createInterface({ input: createReadStream(marksPath) })) {
  if (!line.includes('"min":5,')) continue;
  try {
    const d = JSON.parse(line);
    if (d.min === 5 && lab.has(d.mint) && d.creatorFeesSol != null) fee.set(d.mint, d.creatorFeesSol);
  } catch {}
}
const LINE = [85, 300];
for (const [k, sol] of LINE.entries()) {
  console.log(`\nline ${sol} SOL (rung ${k}), ${fee.size} launches with a minute-5 fee reading, kept: under 80% of the line at minute 5`);
  // Only launches still under 80% of the line at minute five: one already above it passes by definition.
  const rows = [...fee].filter(([m]) => (lab.get(m).cap5_sol ?? 0) < sol * 0.8).map(([m, f]) => {
    const r = lab.get(m);
    const p = JSON.parse(r.p)[k] ?? 0;
    return { f, p, w: r.buyers5 >= 10 ? 1 : 10, y: (r.peak_usd ?? 0) >= sol * r.sol_usd ? 1 : 0 };
  });
  const rate = (xs) => {
    const w = xs.reduce((a, x) => a + x.w, 0);
    return w ? `${((100 * xs.reduce((a, x) => a + x.w * x.y, 0)) / w).toFixed(1)}% of ${xs.length}` : "-";
  };
  const bands = [[0, 0.01], [0.01, 0.05], [0.05, 0.2], [0.2, 1.01]];
  for (const [a, b] of bands) {
    const inBand = rows.filter((x) => x.p >= a && x.p < b);
    console.log(`  odds ${a * 100}-${Math.min(100, b * 100)}%: fee < 0.5 SOL ${rate(inBand.filter((x) => x.f < 0.5))} | fee >= 0.5 SOL ${rate(inBand.filter((x) => x.f >= 0.5))}`);
  }
  console.log(`  all: fee < 0.5 ${rate(rows.filter((x) => x.f < 0.5))} | fee >= 0.5 ${rate(rows.filter((x) => x.f >= 0.5))}`);
}

// Money, not lines: buy at the first candle after minute five (+ slippage on the curve's depth), sell at +50%, at -30%
// or after six hours, a 1% fee each way. The same replay for fee >= 0.5 SOL and for the rest, by odds band.
const candles = db.prepare("SELECT t, o, h, l, c FROM lab_candles WHERE mint = ? ORDER BY t");
const trade = (m) => {
  const r = lab.get(m);
  const born = Math.floor(r.created_at / 1000);
  const cs = candles.all(m);
  const i0 = cs.findIndex((c) => c.t >= born + 360);
  if (i0 < 0) return null;
  const capSol = cs[i0].c / r.sol_usd;
  if (capSol < 30) return null;
  const slip = 0.5 / Math.max(1, Math.sqrt(capSol * 32.19));
  const entry = cs[i0].c * (1 + slip);
  let x = null;
  for (const c of cs.slice(i0 + 1)) {
    if (c.t > cs[i0].t + 6 * 3600) break;
    if (c.l <= entry * 0.7) { x = 0.7; break; }
    if (c.h >= entry * 1.5) { x = 1.5; break; }
    x = c.c / entry;
  }
  return ((x ?? 1) * 0.99 * 0.99) / (1 + slip) - 1;
};
const dbAll = db.prepare("SELECT mint, created_at, p, sol_usd FROM lab_coins WHERE status = 'read'").all();
for (const r of dbAll) if (lab.has(r.mint)) lab.get(r.mint).created_at = r.created_at;
console.log("\nreplay from minute 5 (+50% / -30% / 6 h, 1% fee each way, slippage for 0.5 SOL)");
const mean = (xs) => (xs.length ? `${(xs.reduce((a, b) => a + b, 0) / xs.length * 100).toFixed(1)}% mean, ${(xs.filter((v) => v > 0).length / xs.length * 100).toFixed(0)}% won, n=${xs.length}` : "-");
for (const [a, b] of [[0, 0.05], [0.05, 0.2], [0.2, 1.01], [0, 1.01]]) {
  const hi = [], lo = [];
  for (const [m, f] of fee) {
    const r = lab.get(m);
    if (!r.created_at) continue;
    const p = JSON.parse(r.p)[1] ?? 0;
    if (p < a || p >= b) continue;
    const v = trade(m);
    if (v == null) continue;
    (f >= 0.5 ? hi : lo).push(v);
  }
  console.log(`  odds to $22K ${a * 100}-${Math.min(100, b * 100)}%: fee >= 0.5 ${mean(hi)} | fee < 0.5 ${mean(lo)}`);
}
