// Who are the crowd signal's "losing retail" early buyers? Runs in a throwaway container on the VPS:
//   docker run --rm --memory=1500m -v north:/data:ro -v research:/out --entrypoint node zooai-node /out/crowd-wallets.cjs
// Reads /out/pnl.csv (wallet_pnl since 20 Nov), /out/mints.txt, /out/wallets.txt, /data/lab-snap.db, /out/crowd-fired.json.
const fs = require("node:fs");
const { DatabaseSync } = require("node:sqlite");
const readline = require("node:readline");
const lab = new DatabaseSync("/data/lab-snap.db", { readOnly: true });
const fired = JSON.parse(fs.readFileSync("/out/crowd-fired.json", "utf8"));
const firedSet = new Set(fired.map((f) => f.mint));
const mints = fs.readFileSync("/out/mints.txt", "utf8").split("\n");
const mintId = new Map(mints.map((m, i) => [m, i]));
// controls: live at minute five (cap5 >= 40), in lab_crowd, not fired
const ctl = lab.prepare("SELECT k.mint, c.created_at, c.symbol FROM lab_crowd k JOIN lab_coins c USING (mint) WHERE c.cap5_sol >= 40 AND k.fired = 0").all();
const coins = new Map();
for (const f of fired) coins.set(mintId.get(f.mint), { mint: f.mint, sym: f.symbol, t: Math.floor(f.created_at / 1000), fired: true, pnl: f.pnl, early: [] });
for (const c of ctl) if (mintId.has(c.mint)) coins.set(mintId.get(c.mint), { mint: c.mint, sym: c.symbol, t: Math.floor(c.created_at / 1000), fired: false, early: [] });
const wstats = new Map(); // wallet id -> {sold, wins, coins} across the export, for "how they trade"
(async () => {
  const rl = readline.createInterface({ input: fs.createReadStream("/out/pnl.csv") });
  let first = true;
  for await (const line of rl) {
    if (first) { first = false; continue; }
    const [w, m, i, o, f] = line.split(",");
    const c = coins.get(Number(m));
    if (!c) continue;
    if (Number(f) - c.t <= 300 && Number(i) >= 0.1) c.early.push(Number(w));
  }
  const all = [...coins.values()].filter((c) => c.early.length >= 3);
  const firedC = all.filter((c) => c.fired).sort((a, b) => a.t - b.t);
  const ctlC = all.filter((c) => !c.fired).sort((a, b) => a.t - b.t);
  // How many fired coins each early wallet was early in
  const inFired = new Map();
  for (const c of firedC) for (const w of new Set(c.early)) inFired.set(w, (inFired.get(w) ?? 0) + 1);
  const inCtl = new Map();
  for (const c of ctlC) for (const w of new Set(c.early)) inCtl.set(w, (inCtl.get(w) ?? 0) + 1);
  const hist = (m) => { const h = {}; for (const v of m.values()) { const k = v >= 10 ? "10+" : v >= 5 ? "5-9" : v >= 2 ? "2-4" : "1"; h[k] = (h[k] ?? 0) + 1; } return h; };
  console.log(`fired coins with early list: ${firedC.length}, controls: ${ctlC.length}`);
  console.log("distinct early wallets across fired:", inFired.size, hist(inFired));
  console.log("distinct early wallets across controls:", inCtl.size, hist(inCtl));
  // Overlap: share of a coin's early buyers that were early in a coin of the same group launched in the prior 24 h
  const day = (c) => new Date(c.t * 1000).toISOString().slice(0, 10);
  const overlap = (list, c) => {
    const prev = new Set();
    for (const p of list) if (p.t < c.t && c.t - p.t < 86400) for (const w of p.early) prev.add(w);
    const e = new Set(c.early);
    let k = 0;
    for (const w of e) if (prev.has(w)) k++;
    return e.size ? k / e.size : 0;
  };
  const avg = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
  // sample controls to the same count per day for a fair overlap (overlap grows with list size)
  for (const d of [...new Set(firedC.map(day))].sort()) {
    const f = firedC.filter((c) => day(c) === d);
    const cs = ctlC.filter((c) => day(c) === d);
    const fo = f.map((c) => overlap(firedC, c));
    // controls against a same-size random set of prior controls
    const co = cs.slice(0, 60).map((c) => overlap(cs.filter((x) => x !== c).slice(0, Math.max(1, firedC.filter((x) => x.t < c.t && c.t - x.t < 86400).length)), c));
    console.log(`${d}: fired ${f.length} early-overlap with prior-24h fires ${(100 * avg(fo)).toFixed(0)}%   controls ${cs.length} overlap with as many prior controls ${(100 * avg(co)).toFixed(0)}%`);
  }
  // Per fired coin: overlap, early count, how many of its early wallets are "core" (early in 5+ fired coins)
  const core = new Set([...inFired].filter(([, n]) => n >= 5).map(([w]) => w));
  console.log(`core wallets (early in 5+ fired coins): ${core.size}`);
  for (const c of firedC) {
    const e = new Set(c.early);
    let k = 0;
    for (const w of e) if (core.has(w)) k++;
    console.log(new Date(c.t * 1000).toISOString().slice(5, 16), String(c.sym).slice(0, 13).padEnd(13), `early ${String(e.size).padStart(3)} core ${String(k).padStart(3)} (${((100 * k) / e.size).toFixed(0)}%) overlap24h ${(100 * overlap(firedC, c)).toFixed(0)}% pnl ${c.pnl}`);
  }
  // Core wallets in controls: are they everywhere (generic pump.fun traders) or only in fired coins?
  let ctlCore = 0;
  for (const c of ctlC) { const e = new Set(c.early); let k = 0; for (const w of e) if (core.has(w)) k++; ctlCore += k / e.size; }
  console.log(`controls: mean share of early buyers that are core wallets ${(100 * ctlCore / ctlC.length).toFixed(1)}%`);
  fs.writeFileSync("/out/crowd-core.json", JSON.stringify([...core]));
})();
