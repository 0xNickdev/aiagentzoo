// Group non-idle samples into bursts > MIN ms; for each long burst print top app frames by inclusive time.
import fs from 'node:fs';
const p = JSON.parse(fs.readFileSync(process.argv[2]));
const MIN = Number(process.argv[3] || 400);
const nodes = new Map(p.nodes.map(n => [n.id, n]));
const parent = new Map();
for (const n of p.nodes) for (const c of n.children || []) parent.set(c, n.id);
const idle = new Set(['(idle)', '(program)', '(garbage collector)']);
let t = p.startTime; const samples = [];
for (let i = 0; i < p.samples.length; i++) { t += p.timeDeltas[i]; samples.push([t, p.samples[i]]); }
const name = n => n.callFrame.functionName || '(anon)';
const loc = n => `${name(n)} ${n.callFrame.url.replace(/.*\/src\//, 'src/').replace(/.*node_modules\//, 'nm/')}:${n.callFrame.lineNumber + 1}`;
let bursts = [], cur = null;
for (let i = 0; i < samples.length; i++) {
  const [ts, id] = samples[i]; const n = nodes.get(id);
  const busy = !idle.has(name(n)) || name(n) === '(garbage collector)';
  if (busy && name(n) !== '(idle)' && name(n) !== '(program)') {
    if (!cur || ts - cur.end > 50000) { cur && bursts.push(cur); cur = { start: ts, end: ts, ids: [] }; }
    cur.end = ts; cur.ids.push(id);
  }
}
cur && bursts.push(cur);
const long = bursts.filter(b => (b.end - b.start) / 1000 > MIN);
console.log('total secs', ((t - p.startTime) / 1e6).toFixed(0), 'bursts >', MIN, 'ms:', long.length);
for (const b of long.sort((a, c) => (c.end - c.start) - (a.end - a.start)).slice(0, 12)) {
  const incl = new Map();
  for (const id of b.ids) {
    const seen = new Set(); let x = id;
    while (x) { const n = nodes.get(x); const k = loc(n); if (!seen.has(k)) { seen.add(k); incl.set(k, (incl.get(k) || 0) + 1); } x = parent.get(x); }
  }
  const top = [...incl].filter(([k]) => k.includes('src/') || k.includes('garbage')).sort((a, c) => c[1] - a[1]).slice(0, 14);
  console.log(`\n== burst ${((b.end - b.start) / 1000).toFixed(0)} ms at +${((b.start - p.startTime) / 1e6).toFixed(0)} s, samples ${b.ids.length}`);
  for (const [k, v] of top) console.log(`  ${(v * 100 / b.ids.length).toFixed(0)}%  ${k}`);
}
