// Does the volume-layered odds pick better minute-five candidates than the radar's own model? Same window, same number
// of picks, graded on the lab's CoinGecko outcomes (weighted like the lab), every line.
//   docker exec -i zoo-north node --input-type=module - < scripts/regrade/radar-vs-odds.mjs
import { readFileSync } from "node:fs";
import { Lab } from "/repo/apps/node/src/chain/lab.ts";
import { layered } from "/repo/apps/node/src/chain/odds.ts";
import { RUNG_SOL } from "/repo/apps/node/src/chain/lab.ts";

const lab = new Lab("/data/lab.db", "unused");
const rows = lab.db.prepare("SELECT c.mint, c.created_at, c.p, c.buyers5, c.sol_usd, c.peak_usd, m.sol_in, m.sol_out FROM lab_coins c LEFT JOIN lab_marks m USING (mint) WHERE c.status IN ('read','missing')").all();
const radar = new Map();
for (const line of readFileSync("/data/radar.jsonl", "utf8").split("\n")) {
  if (!line.startsWith('{"mint"')) continue;
  try {
    const d = JSON.parse(line);
    if (d.stage === "candidate" || !d.stage) radar.set(d.mint, d);
  } catch {}
}
const from = Math.min(...rows.map((r) => r.created_at));
const to = Math.max(...rows.map((r) => r.created_at));
const inWin = rows.filter((r) => r.created_at >= from && r.created_at <= to);
const picksRadar = inWin.filter((r) => radar.has(r.mint));
const score = (r) => {
  const p = JSON.parse(r.p);
  const vol = r.sol_in == null ? null : r.sol_in + r.sol_out;
  return vol == null ? p[1] : layered(p[1], 1, vol, r.buyers5);
};
const n = picksRadar.length;
const picksOdds = [...inWin].sort((a, b) => score(b) - score(a)).slice(0, n);
const w = (r) => (r.buyers5 >= 10 ? 1 : 10);
const rate = (xs, sol) => (100 * xs.reduce((a, r) => a + ((r.peak_usd ?? 0) >= sol * r.sol_usd ? 1 : 0), 0)) / Math.max(1, xs.length);
const base = (sol) => (100 * inWin.reduce((a, r) => a + w(r) * ((r.peak_usd ?? 0) >= sol * r.sol_usd ? 1 : 0), 0)) / inWin.reduce((a, r) => a + w(r), 0);
console.log(`window ${new Date(from).toISOString().slice(0, 16)} to ${new Date(to).toISOString().slice(0, 16)}: ${inWin.length} graded launches, radar candidates among them ${n}`);
const overlap = picksOdds.filter((r) => radar.has(r.mint)).length;
console.log(`top ${n} by layered odds; overlap with the radar's picks ${overlap}`);
for (const sol of RUNG_SOL) console.log(`  passed ${String(sol).padStart(4)} SOL: radar ${rate(picksRadar, sol).toFixed(1)}%  layered odds ${rate(picksOdds, sol).toFixed(1)}%  every launch ${base(sol).toFixed(2)}%`);
