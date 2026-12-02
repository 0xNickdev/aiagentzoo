// The radar regrade: every label and side reading taken at minute 20, against what the coin did after.
//   scp north:~/zoo-data/north/radar.jsonl . && node scripts/regrade/regrade.mjs radar.jsonl
// Prints, per group: coins, share that reached 2x and 3x from the minute-20 cap, share that crashed (24 h cap under a
// fifth of the minute-20 cap) and the median best multiple. Coins younger than 24 h after minute 20 are left out.
import { load } from "./load.mjs";

const path = process.argv[2] ?? "radar.jsonl";
const all = load(path);
// --min-cap=100 keeps coins still alive at minute 20, so labels are compared among launches that could still run.
const minCap = Number((process.argv.find((a) => a.startsWith("--min-cap=")) ?? "=0").split("=")[1]);
const rows = all.filter((r) => (r.ageH >= 24 || r.cap24h != null) && r.cap20 >= minCap);

const pct = (k, n) => (n ? `${((100 * k) / n).toFixed(0)}%`.padStart(4) : "   -");
const med = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};
const crashed = (r) => r.cap24h != null && r.cap24h < r.cap20 * 0.2;
function line(name, xs) {
  const n = xs.length;
  const x2 = xs.filter((r) => r.x20 >= 2).length;
  const x3 = xs.filter((r) => r.x20 >= 3).length;
  const cr = xs.filter(crashed).length;
  const m = med(xs.map((r) => r.x20));
  console.log(`  ${name.padEnd(46)} ${String(n).padStart(5)}  2x ${pct(x2, n)}  3x ${pct(x3, n)}  crash ${pct(cr, n)}  median ${m == null ? "-" : m.toFixed(2)}x`);
}
function group(title, keyOf, order) {
  console.log(`\n${title}`);
  const m = new Map();
  for (const r of rows) {
    const k = keyOf(r);
    if (k == null) continue;
    (m.get(k) ?? m.set(k, []).get(k)).push(r);
  }
  const keys = order ?? [...m.keys()].sort();
  for (const k of keys) if (m.has(k)) line(String(k), m.get(k));
}
const bin = (v, edges, fmt = (x) => x) => {
  if (v == null || Number.isNaN(v)) return null;
  for (let i = 0; i < edges.length - 1; i++) if (v >= edges[i] && v < edges[i + 1]) return `${fmt(edges[i])}-${fmt(edges[i + 1])}`;
  return `${fmt(edges[edges.length - 1])}+`;
};

const days = (ms) => new Date(ms).toISOString().slice(0, 10);
console.log(`radar regrade on ${path}: ${all.length} coins read at minute 20, ${rows.length} at least a day past it${minCap ? ` with ${minCap}+ SOL cap at 20` : ""} (${days(rows[0]?.at20 ?? 0)} to ${days(rows[rows.length - 1]?.at20 ?? 0)})`);
line("every coin read at minute 20", rows);

group("Stage", (r) => r.stage, ["confirmed", "rejected"]);
group("Organic label (confirmed only)", (r) => (r.stage === "confirmed" ? r.tag : null), ["organic", "mixed", "looks pumped", "pumped", "botted"]);
group("Organic label (all read at 20)", (r) => r.tag, ["organic", "mixed", "looks pumped", "pumped", "botted"]);
group("Bots among the first 30 buyers", (r) => (r.w?.of ? bin(r.w.bot / r.w.of, [0, 0.1, 0.2, 0.3, 0.5], (x) => `${x * 100}%`) : null));
group("First 30 buyers still holding at 20", (r) => bin(r.firstHold, [0, 0.01, 0.25, 0.5, 0.75], (x) => `${Math.round(x * 100)}%`));
group("Fresh wallets among the first buyers", (r) => (r.w?.of ? bin(r.w.fresh / r.w.of, [0, 0.1, 0.3, 0.5], (x) => `${x * 100}%`) : null));
group("Funders traced: largest group paid by one wallet", (r) => (r.fund?.traced >= 5 ? bin(r.fund.largest, [0, 1, 3, 6, 10]) : null));
group("Funder clustered share of traced", (r) => (r.fund?.traced >= 5 ? bin(r.fund.clustered / r.fund.traced, [0, 0.01, 0.3, 0.6], (x) => `${Math.round(x * 100)}%`) : null));
group("Sniper cohort: share of its earlier launches dumped", (r) => (r.w?.cohort?.launches >= 3 ? bin(r.w.cohort.dumped / r.w.cohort.launches, [0, 0.5, 0.8, 0.95], (x) => `${Math.round(x * 100)}%`) : "no cohort"));
group("Buying shape: top 10 buys share of volume", (r) => (r.stairs ? bin(r.stairs.top10Buys, [0, 0.3, 0.5, 0.7]) : null));
group("Buying shape: trade size spread (CV)", (r) => (r.stairs ? bin(r.stairs.sizeCv, [0, 0.5, 1, 1.5]) : null));
group("Buying shape: max drawdown by minute 20", (r) => (r.stairs ? bin(r.stairs.maxDd, [0, 0.2, 0.4, 0.6]) : null));
group("Dev sold by minute 20", (r) => bin(r.devSold, [0, 1, 50, 100]));
group("Graduated by minute 20", (r) => String(r.grad20));
group("Cap at minute 20, SOL", (r) => bin(r.cap20, [0, 100, 200, 400, 800]));

if (process.argv.includes("--rows")) for (const r of rows) console.log(JSON.stringify(r));
