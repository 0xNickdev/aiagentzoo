// Per-trade replay of tagged picks on a local lab.db copy: each group overall, per day, and with every trade capped at
// +100% plus a bootstrap interval, so one runner cannot make the result.
//   node scripts/crowd/replay-picks.mjs cg.db picks.json
import { readFileSync } from "node:fs";
import { Lab } from "../../apps/node/src/chain/lab.ts";
import { backtest, DEFAULT_STRATEGY } from "../../apps/node/src/chain/lab-api.ts";

const [dbPath, picksPath] = process.argv.slice(2);
const lab = new Lab(dbPath, "unused");
const picks = JSON.parse(readFileSync(picksPath, "utf8"));
const one = (mint, entry) => {
  const b = backtest(lab, { ...DEFAULT_STRATEGY, minP: 0, entryMin: entry }, (m) => m === mint);
  return b.trades ? b.meanPct : null;
};
const stats = (xs) => {
  const n = xs.length;
  if (!n) return "no trades";
  const mean = xs.reduce((a, b) => a + b, 0) / n;
  const cap = xs.map((x) => Math.min(x, 100));
  const capped = cap.reduce((a, b) => a + b, 0) / n;
  const med = [...xs].sort((a, b) => a - b)[Math.floor(n / 2)];
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const bs = [];
  for (let i = 0; i < 2000; i++) {
    let s = 0;
    for (let j = 0; j < n; j++) s += cap[Math.floor(rnd() * n)];
    bs.push(s / n);
  }
  bs.sort((a, b) => a - b);
  return `n ${String(n).padStart(4)}  mean ${mean.toFixed(1).padStart(6)}%  capped ${capped.toFixed(1).padStart(6)}%  90% ${bs[100].toFixed(1).padStart(6)}..${bs[1900].toFixed(1).padStart(5)}  median ${med.toFixed(1).padStart(6)}  won ${((100 * xs.filter((x) => x > 0).length) / n).toFixed(0)}%`;
};
const day = (p) => new Date(p.createdAt).toISOString().slice(0, 10);
for (const entry of [6, 8]) {
  console.log(`\nentry minute ${entry}, net of 1% fee each way and slippage`);
  const rows = picks.map((p) => ({ p, r: one(p.mint, entry) })).filter((x) => x.r !== null);
  for (const g of [...new Set(picks.map((p) => p.group))]) {
    const xs = rows.filter((x) => x.p.group === g);
    console.log(`  ${g.padEnd(10)} ${stats(xs.map((x) => x.r))}`);
    if (g === picks[0].group) for (const d of [...new Set(xs.map((x) => day(x.p)))].sort()) console.log(`    ${d} ${stats(xs.filter((x) => day(x.p) === d).map((x) => x.r))}`);
  }
}
