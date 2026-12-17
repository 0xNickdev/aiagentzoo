// Filter study (17 Dec): replays the radar's minute-5 candidates on lab.db candles (real fills, fee 1% each way,
// slippage), grouped by what the minute-20 reading said, per week. Run in a throwaway container on a COPY of lab.db:
//   node replay.mjs /tmp/lab.db /data/radar.jsonl
import { readFileSync } from "node:fs";
import { Lab } from "/repo/apps/node/src/chain/lab.ts";
import { backtest, DEFAULT_STRATEGY } from "/repo/apps/node/src/chain/lab-api.ts";

const [dbPath, radarPath] = process.argv.slice(2);
const cand = new Map();
for (const line of readFileSync(radarPath, "utf8").split("\n")) {
  if (!line) continue;
  let d; try { d = JSON.parse(line); } catch { continue; }
  if (!d.kind && d.mint && d.createdAt) { if (!cand.has(d.mint)) cand.set(d.mint, { ...d, stage: null }); }
  else if (d.kind === "stage" && cand.has(d.mint)) cand.get(d.mint).stage = d;
}
const C = [...cand.values()];
const rose = (c) => c.stage && c.stage.capAt20 >= c.capAtSignal * 1.2;
const stops = (c) => c.stage?.stops ?? [];
const holderStop = (s) => /^(dev holds|bundlers hold)/.test(s);
const groups = {
  "all candidates": [6, () => true],
  "all candidates @21": [21, (c) => !!c.stage],
  "confirmed (today)": [21, (c) => c.stage?.stage === "confirmed"],
  "rejected (today)": [21, (c) => c.stage?.stage === "rejected"],
  "rose 20%+ any": [21, (c) => rose(c)],
  "rose, no stop": [21, (c) => rose(c) && !stops(c).length],
  "rose, holder stop only": [21, (c) => rose(c) && stops(c).length && stops(c).every(holderStop)],
  "rose, other stop": [21, (c) => rose(c) && stops(c).some((s) => !holderStop(s))],
  "rose, dev sold 50-89": [21, (c) => rose(c) && c.stage.devSold >= 50 && c.stage.devSold < 90],
  "rose, dev sold <50": [21, (c) => rose(c) && c.stage.devSold < 50],
  "rose, organic": [21, (c) => rose(c) && c.stage.organic === "organic"],
  "rose, mixed": [21, (c) => rose(c) && c.stage.organic === "mixed"],
  "rose, botted": [21, (c) => rose(c) && c.stage.organic === "botted"],
  "rose, pumped": [21, (c) => rose(c) && c.stage.organic === "pumped"],
  "not rose": [21, (c) => c.stage && !rose(c)],
  "not rose, organic": [21, (c) => c.stage && !rose(c) && c.stage.organic === "organic"],
  "@6 strong": [6, (c) => c.tier === "strong"],
  "@6 watch": [6, (c) => c.tier === "watch"],
  "@6 cap5 <100": [6, (c) => c.capAtSignal < 100],
  "@6 cap5 100-200": [6, (c) => c.capAtSignal >= 100 && c.capAtSignal < 200],
  "@6 cap5 200+": [6, (c) => c.capAtSignal >= 200],
};
const lab = new Lab(dbPath, "unused");
const rules = { default: {}, "TP2/3 trail20": { takeProfit: [{ x: 2, part: 0.5 }, { x: 3, part: 0.5 }], trail: 0.2 } };
const wk = (t) => new Date(Math.floor((t - 4 * 864e5) / (7 * 864e5)) * 7 * 864e5 + 4 * 864e5).toISOString().slice(5, 10);
console.log(`${C.length} candidates, ${C.filter((c) => c.stage).length} with a minute-20 reading`);
for (const [rn, rs] of Object.entries(rules)) {
  const byEntry = {};
  for (const e of [6, 21]) {
    const b = backtest(lab, { ...DEFAULT_STRATEGY, ...rs, minP: 0, entryMin: e }, (m) => cand.has(m), { list: true });
    byEntry[e] = new Map((b.list ?? b.trades_list ?? []).map((t) => [t.mint, t]));
  }
  console.log(`\n== ${rn} ==  group: n, net mean %, win %, per week net (n)`);
  for (const [g, [e, pred]] of Object.entries(groups)) {
    const ts = C.filter(pred).map((c) => byEntry[e].get(c.mint)).filter(Boolean);
    if (!ts.length) { console.log(`${g.padEnd(24)} 0`); continue; }
    const m = (xs) => (xs.reduce((a, t) => a + t.pnlPct, 0) / xs.length).toFixed(1);
    const weeks = {};
    for (const t of ts) (weeks[wk(t.launchedAt)] ??= []).push(t);
    const w = Object.keys(weeks).sort().map((k) => `${k}:${m(weeks[k])}(${weeks[k].length})`).join(" ");
    console.log(`${g.padEnd(24)} ${String(ts.length).padStart(5)} ${m(ts).padStart(6)} ${(100 * ts.filter((t) => t.pnlPct > 0).length / ts.length).toFixed(0).padStart(4)}  ${w}`);
  }
}
