# Early entry study (17 Dec): buy at minute 2 or 3 on the pump.fun curve (price from our own marks), sell at minute 5
# or 20 at the curve price then. 0.5 SOL, 1% fee each way, slippage on the curve depth. Rules are chosen on the weeks
# before 7 Dec and judged on the weeks after. Run on the VPS: python3 early.py ~/zoo-data/north/chain-marks.jsonl
import json, sys, itertools, datetime
cap = lambda s: (30 + (s or 0)) ** 2 / 32.19
FULL = cap(80)
M = {}
KEEP = ("curveSol", "buyers", "solIn", "solOut", "bundlersHeldPct", "top5BuyingPct", "creatorSoldPct", "churnPct", "tinyBuyShare", "maxBuySol", "graduated", "score")
def lines(path):
    # Read in pieces: a line longer than the limit comes back split, fails to parse and is skipped.
    with open(path, "rb") as f:
        while True:
            b = f.readline(100000)
            if not b: return
            yield b.decode("utf8", "ignore")
for line in lines(sys.argv[1]):
    i = line.find('"min":')
    if i < 0: continue
    mn = line[i + 6:i + 8].rstrip(',')
    if mn not in ("2", "3", "5", "20"): continue
    try: d = json.loads(line)
    except Exception: continue
    m = M.setdefault(d["mint"], {"t": d["createdAt"]})
    if d["min"] not in m: m[d["min"]] = {k: d.get(k) for k in KEEP}
print(len(M), "coins")
def px(r):
    if r is None: return None
    if r.get("graduated"): return FULL
    return cap(r.get("curveSol"))
def trade(p_in, p_out, size=0.5):
    s_in = size / max(1, (p_in * 32.19) ** 0.5); s_out = size / max(1, (p_out * 32.19) ** 0.5)
    return (p_out / p_in) * (1 - s_in) / (1 + s_out) * 0.99 * 0.99 - 1
SPLIT = datetime.datetime(2026, 12, 7).timestamp() * 1000
def week(t): return datetime.datetime.utcfromtimestamp(t / 1000).strftime("%m-%d")[:5] if False else datetime.datetime.utcfromtimestamp((t // 604800000) * 604800000 / 1000).strftime("%m-%d")
for entry in (2, 3):
  for ex in (5, 20):
    rows = []
    for mint, m in M.items():
        a = m.get(entry)
        if not a or a.get("graduated") or not a.get("curveSol"): continue
        b = m.get(ex)
        pi = px(a); po = px(b)
        rows.append((m, a, (trade(pi, po) if po else None)))
    miss = sum(r[2] is None for r in rows)
    def stat(rs, missing_as):
        v = [(r[2] if r[2] is not None else missing_as) for r in rs]
        return (len(v), sum(v) / len(v) * 100 if v else 0)
    print(f"\n== buy min {entry}, sell min {ex}: {len(rows)} coins, {miss} with no reading at min {ex} (counted -60% / 0%)")
    n, mu = stat(rows, -0.6); print(f"  all: n {n} mean {mu:.1f}%  (missing as 0: {stat(rows,0)[1]:.1f}%)")
    grid = {"buyers": [10, 20, 40, 80], "solIn": [5, 10, 20, 40], "top5": [101, 60, 40], "held": [-1, 10, 30], "devsold": [101, 1]}
    res = []
    for b_, s_, t_, h_, d_ in itertools.product(*grid.values()):
        f = lambda a: (a.get("buyers") or 0) >= b_ and (a.get("solIn") or 0) >= s_ and (a.get("top5BuyingPct") or 0) < t_ and (a.get("bundlersHeldPct") or 0) > h_ - 1e-9 and (a.get("creatorSoldPct") or 0) < d_
        tr = [r for r in rows if r[0]["t"] < SPLIT and f(r[1])]; te = [r for r in rows if r[0]["t"] >= SPLIT and f(r[1])]
        if len(tr) < 100: continue
        res.append((stat(tr, -0.6)[1], (b_, s_, t_, h_, d_), tr, te))
    res.sort(key=lambda x: -x[0])
    for mu_tr, key, tr, te in res[:5]:
        wk = {}
        for r in te: wk.setdefault(week(r[0]["t"]), []).append(r)
        ws = " ".join(f"{k}:{stat(v,-0.6)[1]:.1f}({len(v)})" for k, v in sorted(wk.items()))
        print(f"  buyers>={key[0]} solIn>={key[1]} top5<{key[2]} bundleHeld>={key[3]} devSold<{key[4]}: train {len(tr)} {mu_tr:.1f}% | test {len(te)} {stat(te,-0.6)[1]:.1f}% (missing 0: {stat(te,0)[1]:.1f}%) | {ws}")
