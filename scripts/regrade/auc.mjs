// AUC of each minute-20 reading among coins alive at 20 (100+ SOL), for reaching 2x and for crashing, with a rough
// 95% interval (Hanley-McNeil). Usage: node scripts/regrade/auc.mjs radar.jsonl
import { load } from "./load.mjs";
const rows = load(process.argv[2]).filter((r) => (r.ageH >= 24 || r.cap24h != null) && r.cap20 >= 100);
const auc = (xs) => { const p = xs.filter((x) => x.y), n = xs.filter((x) => !x.y); let s = 0; for (const a of p) for (const b of n) s += a.v > b.v ? 1 : a.v === b.v ? 0.5 : 0; return p.length && n.length ? s / (p.length * n.length) : null; };
const feats = {
  "organic score": (r) => r.organicScore, "first30 holding": (r) => r.firstHold, "bots share": (r) => (r.w?.of ? -r.w.bot / r.w.of : null),
  "fresh share": (r) => (r.w?.of ? r.w.fresh / r.w.of : null), "fund largest": (r) => (r.fund?.traced >= 5 ? -r.fund.largest : null),
  "cohort dumped": (r) => (r.w?.cohort?.launches >= 3 ? -r.w.cohort.dumped / r.w.cohort.launches : null), "maxDd (low better)": (r) => (r.stairs ? -r.stairs.maxDd : null),
  "size CV (low)": (r) => (r.stairs ? -r.stairs.sizeCv : null), "rise to 20": (r) => r.stairs?.rise ?? null, "cap20/cap5": (r) => r.cap20 / r.cap5, "cap20 (lower)": (r) => -r.cap20,
  "dev sold (less)": (r) => -r.devSold, "RB score": (r) => r.scores.RB ?? null, "G score": (r) => r.scores.G ?? null, "pnlUp share": (r) => (r.w?.of ? r.w.pnlUp / r.w.of : null),
  "median wallet age": (r) => r.w?.medianAgeDays ?? null, "confirmed": (r) => (r.stage === "confirmed" ? 1 : 0),
};
for (const tgt of ["2x", "crash"]) {
  console.log(`\ntarget ${tgt} (n=${rows.length})`);
  for (const [k, f] of Object.entries(feats)) {
    const xs = rows.map((r) => ({ v: f(r), y: tgt === "2x" ? r.x20 >= 2 : r.cap24h != null && r.cap24h < r.cap20 * 0.2 })).filter((x) => x.v != null && !Number.isNaN(x.v));
    const a = auc(xs); const np = xs.filter((x) => x.y).length;
    // rough 95% interval half-width for AUC (Hanley-McNeil)
    const nn = xs.length - np, q1 = a / (2 - a), q2 = (2 * a * a) / (1 + a);
    const se = Math.sqrt((a * (1 - a) + (np - 1) * (q1 - a * a) + (nn - 1) * (q2 - a * a)) / (np * nn));
    console.log(`  ${k.padEnd(22)} n=${String(xs.length).padStart(3)} pos=${String(np).padStart(3)}  AUC ${a?.toFixed(2)} ± ${(1.96 * se).toFixed(2)}`);
  }
}
