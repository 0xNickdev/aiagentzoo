// Reads each pick's CoinGecko minute candles (with the node's key) and replays real trades on them, per group:
// the v3 model's top picks per day, the live radar's candidates on the same days, and random live launches.
//   docker exec -i zoo-north node --input-type=module - < scripts/radar-v3/trade-check.mjs
import { readFileSync } from "node:fs";
import { Lab } from "/repo/apps/node/src/chain/lab.ts";
import { backtest, DEFAULT_STRATEGY } from "/repo/apps/node/src/chain/lab-api.ts";

const picks = JSON.parse(readFileSync("/tmp/picks.json", "utf8"));
const from = Math.min(...picks.map((p) => p.createdAt)), to = Math.max(...picks.map((p) => p.createdAt));
// The live radar's candidates on the same days, its top 20 a day by its own score.
const radar = [];
for (const line of readFileSync("/data/radar.jsonl", "utf8").split("\n")) {
  if (!line.startsWith('{"mint"')) continue;
  try {
    const d = JSON.parse(line);
    if (d.createdAt >= from && d.createdAt <= to && d.scores) radar.push({ mint: d.mint, createdAt: d.createdAt, score: Math.max(d.scores.RB ?? 0, d.scores.G ?? 0), day: new Date(d.createdAt).toISOString().slice(0, 10) });
  } catch {}
}
const byDay = new Map();
for (const r of radar) (byDay.get(r.day) ?? byDay.set(r.day, []).get(r.day)).push(r);
for (const xs of byDay.values()) xs.sort((a, b) => b.score - a.score).slice(0, 20).forEach((r, i) => picks.push({ mint: r.mint, createdAt: r.createdAt, rank: i, group: "radar" }));

const lab = new Lab(":memory:", process.env.COINGECKO_API_KEY);
const seen = new Set();
for (const p of picks) if (!seen.has(p.mint)) (seen.add(p.mint), lab.queue({ mint: p.mint, symbol: "", createdAt: p.createdAt, p: [1, 1, 1, 1], cap5Sol: null, buyers5: 50, solUsd: 72 }));
let done = 0;
while (true) {
  const r = await lab.read(Date.now(), 100);
  if (!(r.read + r.missing)) break;
  done += r.read + r.missing;
}
console.log(`${seen.size} coins read from CoinGecko (${done})`);
const groups = { model10: (p) => p.group === "model" && p.rank < 10, model20: (p) => p.group === "model", radar10: (p) => p.group === "radar" && p.rank < 10, radar20: (p) => p.group === "radar", random: (p) => p.group === "random20" };
const rules = {
  "TP 1.5/2 + trail 15% (default)": {},
  "trail 15% only": { takeProfit: [{ x: 100, part: 1 }] },
  "TP 2/3 + trail 20%": { takeProfit: [{ x: 2, part: 0.5 }, { x: 3, part: 0.5 }], trail: 0.2 },
  "TP 1.5 all": { takeProfit: [{ x: 1.5, part: 1 }], trail: undefined },
};
for (const entry of [6, 8]) {
  console.log(`\nentry minute ${entry}`);
  for (const [g, pred] of Object.entries(groups)) {
    const set = new Set(picks.filter(pred).map((p) => p.mint));
    for (const [rn, rs] of Object.entries(rules)) {
      const b = backtest(lab, { ...DEFAULT_STRATEGY, ...rs, minP: 0, entryMin: entry }, (m) => set.has(m));
      console.log(`  ${g.padEnd(8)} ${rn.padEnd(32)} ${String(b.trades).padStart(4)} trades  won ${String(b.beforeCosts?.winRate ?? "-").padStart(5)}%  gross ${String(b.beforeCosts?.meanPct ?? "-").padStart(6)}%  net ${String(b.meanPct).padStart(6)}%  median ${b.medianPct}`);
    }
  }
}
