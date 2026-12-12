// True stalls: consecutive non-idle samples (no (idle)/(program) in between). Top frames incl. natives.
import fs from 'node:fs';
const p = JSON.parse(fs.readFileSync(process.argv[2])); const MIN = Number(process.argv[3] || 700);
const nodes = new Map(p.nodes.map(n => [n.id, n])); const parent = new Map();
for (const n of p.nodes) for (const c of n.children || []) parent.set(c, n.id);
const nm = n => n.callFrame.functionName || '(anon)';
const loc = n => `${nm(n)} ${n.callFrame.url.replace(/.*\/src\//, 'src/').replace(/.*node_modules\//, 'nm/')}:${n.callFrame.lineNumber + 1}`;
let t = p.startTime, runs = [], cur = null;
for (let i = 0; i < p.samples.length; i++) { t += p.timeDeltas[i]; const n = nodes.get(p.samples[i]);
  if (nm(n) === '(idle)' || nm(n) === '(program)') { if (cur) { runs.push(cur); cur = null; } continue; }
  if (!cur) cur = { s: t, e: t, ids: [] }; cur.e = t; cur.ids.push(p.samples[i]); }
for (const r of runs.filter(r => (r.e - r.s) / 1000 > MIN).sort((a, b) => (b.e - b.s) - (a.e - a.s)).slice(0, 8)) {
  const incl = new Map(), self = new Map();
  for (const id of r.ids) { const n0 = nodes.get(id); self.set(loc(n0), (self.get(loc(n0)) || 0) + 1);
    const seen = new Set(); let x = id; while (x) { const k = loc(nodes.get(x)); if (!seen.has(k)) { seen.add(k); incl.set(k, (incl.get(k) || 0) + 1); } x = parent.get(x); } }
  console.log(`\n== stall ${((r.e - r.s) / 1000).toFixed(0)} ms at +${((r.s - p.startTime) / 1e6).toFixed(0)} s`);
  console.log(' incl:', [...incl].filter(([k]) => k.includes('src/')).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([k, v]) => `${(v * 100 / r.ids.length).toFixed(0)}% ${k}`).join('\n       '));
  console.log(' self:', [...self].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k, v]) => `${(v * 100 / r.ids.length).toFixed(0)}% ${k}`).join(' | '));
}
