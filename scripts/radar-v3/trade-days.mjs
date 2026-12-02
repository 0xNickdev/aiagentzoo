// Per-trade replay of a picks file on CoinGecko candles: results per day, mean with each trade capped at +100%,
// and a bootstrap interval, so one runner cannot make the result.
//   docker exec -i -e PICKS=/tmp/picks2.json zoo-north node --input-type=module - < scripts/radar-v3/trade-days.mjs
import { readFileSync } from "node:fs";
import { Lab } from "/repo/apps/node/src/chain/lab.ts";
import { backtest, DEFAULT_STRATEGY } from "/repo/apps/node/src/chain/lab-api.ts";

const picks = JSON.parse(readFileSync(process.env.PICKS, "utf8"));
const lab = new Lab(":memory:", process.env.COINGECKO_API_KEY);
for (const p of picks) if (!lab.has(p.mint)) lab.queue({ mint: p.mint, symbol: "", createdAt: p.createdAt, p: [1, 1, 1, 1], cap5Sol: null, buyers5: 50, solUsd: 72 });
while (true) {
  const r = await lab.read(Date.now(), 100);
  if (!(r.read + r.missing)) break;
}
const one = (mint, entry) => {
  const b = backtest(lab, { ...DEFAULT_STRATEGY, minP: 0, entryMin: entry }, (m) => m === mint);
  return b.trades ? b.meanPct : null;
};
const day = (p) => p.day ?? new Date(p.createdAt).toISOString().slice(0, 10);
const stats = (xs) => {
  const n = xs.length;
  if (!n) return "no trades";
  const mean = xs.reduce((a, b) => a + b, 0) / n;
  const capped = xs.map((x) => Math.min(x, 100)).reduce((a, b) => a + b, 0) / n;
  // bootstrap 90% interval of the capped mean
  const bs = [];
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  for (let i = 0; i < 2000; i++) {
    let s = 0;
    for (let j = 0; j < n; j++) s += Math.min(xs[Math.floor(rnd() * n)], 100);
    bs.push(s / n);
  }
  bs.sort((a, b) => a - b);
  return `n ${String(n).padStart(3)}  mean ${mean.toFixed(1).padStart(6)}%  capped ${capped.toFixed(1).padStart(6)}%  90% ${bs[100].toFixed(1)}..${bs[1900].toFixed(1)}  won ${((100 * xs.filter((x) => x > 0).length) / n).toFixed(0)}%`;
};
for (const entry of [6, 8]) {
  console.log(`\nentry minute ${entry} (net of 1% fee each way and slippage)`);
  for (const [name, pred] of [["model top10", (p) => p.group === "model" && p.rank < 10], ["model top20", (p) => p.group === "model"], ["random live", (p) => p.group === "random20"]]) {
    const xs = picks.filter(pred).map((p) => ({ p, r: one(p.mint, entry) })).filter((x) => x.r !== null);
    console.log(`  ${name.padEnd(12)} ${stats(xs.map((x) => x.r))}`);
    if (name === "model top20") {
      const days = [...new Set(xs.map((x) => day(x.p)))].sort();
      for (const d of days) console.log(`      ${d}  ${stats(xs.filter((x) => day(x.p) === d).map((x) => x.r))}`);
    }
  }
}
