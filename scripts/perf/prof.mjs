// CPU profile of the process listening on inspector 9229, for N seconds.
const secs = Number(process.argv[2] || 300);
const out = process.argv[3] || '/tmp/north.cpuprofile';
const list = await (await fetch('http://127.0.0.1:9229/json/list')).json();
const ws = new WebSocket(list[0].webSocketDebuggerUrl);
let id = 0; const wait = new Map();
const send = (method, params = {}) => new Promise(r => { const i = ++id; wait.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && wait.has(m.id)) { wait.get(m.id)(m); wait.delete(m.id); } };
await new Promise(r => ws.onopen = r);
await send('Profiler.enable');
await send('Profiler.setSamplingInterval', { interval: 1000 });
await send('Profiler.start');
console.log('profiling', secs, 's');
await new Promise(r => setTimeout(r, secs * 1000));
const res = await send('Profiler.stop');
(await import('node:fs')).writeFileSync(out, JSON.stringify(res.result.profile));
console.log('wrote', out);
ws.close(); process.exit(0);
