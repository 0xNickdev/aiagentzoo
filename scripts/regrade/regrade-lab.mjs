// The 5 Dec regrade: every radar side label at minute 20, against what the coin did after, in two halves of time.
//   node scripts/regrade/regrade-lab.mjs radar.jsonl lab.db
// Outcomes: the radar's own 2x from the minute-20 cap (all days), and for launches the Lab graded (from 30 Nov) the
// CoinGecko candles: 2x after minute 20 and a real trade bought at minute 20 with the Lab's default exits, after costs.
// Population: coins alive at minute 20 (cap 100+ SOL) and a day past it. Each label is compared with the rest of that
// population in the same half; the 90% interval is a bootstrap of the difference.
//
// 5 Dec run (492 coins alive at 20, 26 Nov - 4 Dec; Lab trades only from 30 Nov): no label separates which live coin
// doubles in both halves. Confirmed 36% vs 36% / 30% vs 39%; organic 40 vs 35 / 33 vs 40 (Lab trade -24% vs -11%);
// botted 31 vs 38 / 44 vs 30 (Lab trade -9% vs -23%), so the botted stop was dropped; fund cluster 3+ 32 vs 28 / 47 vs
// 33; sniper cohort 37 vs 36 / 42 vs 35; first 30 holding 48 vs 28 / 28 vs 38 (flips). Pool-drain template (chosen on
// 27 Nov - 1 Dec): 1-4 Dec bought at 20, 13 trades -44% vs -12% (interval -56..-6), a warning that held, small n.
// Farm stop: 5 coins in all, too few to grade.
import { load } from "./load.mjs";
import { Lab } from "../../apps/node/src/chain/lab.ts";
import { backtest, DEFAULT_STRATEGY } from "../../apps/node/src/chain/lab-api.ts";
import { drainTemplate, farmed, in5Of } from "../../apps/node/src/chain/radar.ts";

const [radarPath, labPath] = process.argv.slice(2);
const SPLIT = Date.parse("2026-12-01T00:00:00Z");
const rows = load(radarPath).filter((r) => (r.ageH >= 24 || r.cap24h != null) && r.cap20 >= 100);
const lab = labPath ? new Lab(labPath, "unused") : null;
const trades = new Map();
const after20 = new Map();
if (lab) {
  const keep = new Set(rows.map((r) => r.mint));
  const b = backtest(lab, { ...DEFAULT_STRATEGY, minP: 0, entryMin: 20 }, (m) => keep.has(m), { list: true });
  for (const t of b.list) trades.set(t.mint, t.pnlPct);
  const coin = lab.db.prepare("SELECT created_at, sol_usd FROM lab_coins WHERE mint = ?");
  const cs = lab.db.prepare("SELECT t, h, c FROM lab_candles WHERE mint = ? ORDER BY t");
  for (const m of keep) {
    const c = coin.get(m);
    if (!c) continue;
    const born = Math.floor(c.created_at / 1000);
    const all = cs.all(m);
    const at = all.filter((x) => x.t + 60 <= born + 20 * 60);
    const fut = all.filter((x) => x.t >= born + 20 * 60);
    if (!at.length || !fut.length) continue;
    after20.set(m, Math.max(...fut.map((x) => x.h)) / at[at.length - 1].c);
  }
}

const LABELS = {
  "confirmed at 20": (r) => r.stage === "confirmed",
  "organic tag": (r) => r.tag === "organic",
  "botted tag": (r) => r.tag === "botted",
  "farm (half the first buyers from one funder)": (r) => farmed(r.fund),
  "fund cluster: largest group 3+": (r) => (r.fund?.traced >= 5 ? r.fund.largest >= 3 : null),
  "sniper cohort, 80%+ of its launches dumped": (r) => (r.w?.cohort?.launches >= 3 ? r.w.cohort.dumped / r.w.cohort.launches >= 0.8 : false),
  "pool-drain template": (r) => drainTemplate({ graduated: Boolean(r.grad20), poolSol: r.poolSol, buys5: r.at5?.buys ?? null, in5: in5Of(r.reasons) }),
  "first 30 still holding 50%+": (r) => (r.firstHold == null ? null : r.firstHold >= 0.5),
};

let seed = 11;
const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
function diffCi(a, b, n = 2000) {
  if (a.length < 3 || b.length < 3) return null;
  const d = [];
  for (let i = 0; i < n; i++) {
    let sa = 0, sb = 0;
    for (let j = 0; j < a.length; j++) sa += a[Math.floor(rnd() * a.length)];
    for (let j = 0; j < b.length; j++) sb += b[Math.floor(rnd() * b.length)];
    d.push(sa / a.length - sb / b.length);
  }
  d.sort((x, y) => x - y);
  return [d[Math.floor(0.05 * n)], d[Math.floor(0.95 * n)]];
}
const fmt = (a, b, scale, unit) => {
  if (!a.length) return "-".padEnd(44);
  const ci = diffCi(a, b);
  return `${String(a.length).padStart(3)}: ${(scale * mean(a)).toFixed(0).padStart(4)}${unit} vs ${(scale * mean(b)).toFixed(0).padStart(4)}${unit}${ci ? ` (diff ${(scale * ci[0]).toFixed(0)}..${(scale * ci[1]).toFixed(0)})` : ""}`.padEnd(44);
};

const halves = [["26-30 Nov", (r) => r.at20 < SPLIT], ["1-4 Dec", (r) => r.at20 >= SPLIT]];
console.log(`radar regrade, coins alive at minute 20 (100+ SOL), a day past it: ${rows.length}; Lab-graded ${after20.size}, traded ${trades.size}`);
for (const [h, inH] of halves) {
  const hs = rows.filter(inH);
  const tr = hs.filter((r) => trades.has(r.mint)).map((r) => trades.get(r.mint));
  console.log(`  ${h}: ${hs.length} coins, radar 2x ${((100 * hs.filter((r) => r.x20 >= 2).length) / hs.length).toFixed(0)}%; Lab trades at minute 20: ${tr.length}${tr.length ? `, mean ${mean(tr).toFixed(1)}%` : ""}`);
}
console.log("\nlabel | half | radar 2x after 20 (label vs rest) | Lab 2x after 20 | Lab trade at 20, net");
for (const [name, f] of Object.entries(LABELS)) {
  console.log(name);
  for (const [h, inH] of halves) {
    const hs = rows.filter(inH).filter((r) => f(r) != null);
    const yes = hs.filter((r) => f(r));
    const no = hs.filter((r) => !f(r));
    const x2 = (xs) => xs.map((r) => (r.x20 >= 2 ? 1 : 0));
    const lab2 = (xs) => xs.filter((r) => after20.has(r.mint)).map((r) => (after20.get(r.mint) >= 2 ? 1 : 0));
    const tr = (xs) => xs.filter((r) => trades.has(r.mint)).map((r) => trades.get(r.mint));
    console.log(`  ${h.padEnd(10)} ${fmt(x2(yes), x2(no), 100, "%")} ${fmt(lab2(yes), lab2(no), 100, "%")} ${fmt(tr(yes), tr(no), 1, "%")}`);
  }
}
