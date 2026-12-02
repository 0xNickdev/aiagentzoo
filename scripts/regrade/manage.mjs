// Exit rules on the lab's CoinGecko candles, checked out of time: every rule is scored on the older half of launches
// and on the newer half separately, so a rule that only fits one stretch of days shows it. Also the radar's labels
// (organic / mixed / botted at minute 20) as filters, for the botted-runner question.
//   docker exec -i zoo-north node --input-type=module - < scripts/regrade/manage.mjs
import { readFileSync } from "node:fs";
import { Lab } from "/repo/apps/node/src/chain/lab.ts";
import { backtest, DEFAULT_STRATEGY } from "/repo/apps/node/src/chain/lab-api.ts";

const lab = new Lab("/data/lab.db", "unused");
const rows = lab.db.prepare("SELECT c.mint, c.created_at, c.p, m.sol_in, m.sol_out, m.serial, c.symbol FROM lab_coins c LEFT JOIN lab_marks m USING (mint) WHERE c.status IN ('read','missing') ORDER BY c.created_at").all();
const named = new Map();
for (const r of rows) named.set(r.symbol, (named.get(r.symbol) ?? 0) + 1);
const mid = rows[Math.floor(rows.length / 2)].created_at;
const screened = (r) => (JSON.parse(r.p)[1] ?? 0) >= 0.05 && (r.sol_in ?? 0) + (r.sol_out ?? 0) >= 100 && !r.serial && (named.get(r.symbol) ?? 0) < 5;
const half = (old) => new Set(rows.filter((r) => (old ? r.created_at < mid : r.created_at >= mid)).map((r) => r.mint));
const OLD = half(true), NEW = half(false);
const keepScreen = new Set(rows.filter(screened).map((r) => r.mint));
const run = (s, keep) => {
  const b = backtest(lab, { ...DEFAULT_STRATEGY, ...s, minP: 0 }, keep);
  return `${String(b.trades).padStart(4)} trades  gross ${String(b.beforeCosts?.meanPct ?? "-").padStart(6)}%  net ${String(b.meanPct).padStart(6)}%`;
};
const rules = [
  ["TP 1.5x/2x, stop 40%", {}],
  ["  + trailing 15%", { trail: 0.15 }],
  ["  + trailing 20%", { trail: 0.2 }],
  ["  + trailing 30%", { trail: 0.3 }],
  ["TP 2x/3x, stop 40%, trailing 20%", { takeProfit: [{ x: 2, part: 0.5 }, { x: 3, part: 0.5 }], trail: 0.2 }],
  ["no TP, stop 40%, trailing 20%", { takeProfit: [{ x: 100, part: 1 }], trail: 0.2 }],
  ["no TP, stop 30%, trailing 25%", { takeProfit: [{ x: 100, part: 1 }], stop: 0.3, trail: 0.25 }],
];
for (const entry of [5, 20]) {
  console.log(`\nScreened launches (odds >= 5% on $22K, 100+ SOL by min 5, no serial dev, no copies), entry minute ${entry}`);
  for (const [name, s] of rules) {
    const st = { rung: 1, entryMin: entry, ...s };
    console.log(`  ${name.padEnd(36)} older half ${run(st, (m) => keepScreen.has(m) && OLD.has(m))} | newer half ${run(st, (m) => keepScreen.has(m) && NEW.has(m))}`);
  }
}

// The radar's minute-20 label as a filter (Hog's botted-runner question), entry at minute 20.
const tags = new Map();
for (const line of readFileSync("/data/radar.jsonl", "utf8").split("\n")) {
  if (!line.includes('"kind":"stage"')) continue;
  try {
    const d = JSON.parse(line);
    if (d.organic?.tag) tags.set(d.mint, { tag: d.organic.tag, stage: d.stage });
  } catch {}
}
console.log(`\nRadar candidates read at minute 20 with a label: ${tags.size}; graded by the lab: ${[...tags.keys()].filter((m) => rows.some((r) => r.mint === m)).length}`);
for (const tag of ["organic", "mixed", "botted", "pumped"]) {
  const keep = (m) => tags.get(m)?.tag === tag;
  for (const [name, s] of [rules[0], rules[2], rules[5]]) console.log(`  ${tag.padEnd(8)} ${name.padEnd(36)} ${run({ rung: 1, entryMin: 20, ...s }, keep)}`);
}
for (const stage of ["confirmed"]) {
  const keep = (m) => tags.get(m)?.stage === stage;
  for (const [name, s] of [rules[0], rules[2], rules[5]]) console.log(`  ${stage} ${name.padEnd(36)} ${run({ rung: 1, entryMin: 20, ...s }, keep)}`);
}
