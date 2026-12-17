# The one rule that held (17 Dec): at minute 2, 10+ buyers, 5+ SOL in, dev sold nothing; sell at minute 5 (or 3).
# Stricter costs: 1.25% fee each way and a 0.002 SOL tip each way; median, win rate, mean without the top 1%.
import json, sys, datetime, statistics
cap = lambda s: (30 + (s or 0)) ** 2 / 32.19
FULL = cap(80)
def lines(p):
    with open(p, "rb") as f:
        while True:
            b = f.readline(100000)
            if not b: return
            yield b.decode("utf8", "ignore")
M = {}
for line in lines(sys.argv[1]):
    i = line.find('"min":'); mn = line[i + 6:i + 8].rstrip(',') if i >= 0 else ""
    if mn not in ("2", "3", "5"): continue
    try: d = json.loads(line)
    except Exception: continue
    m = M.setdefault(d["mint"], {"t": d["createdAt"]})
    m.setdefault(d["min"], (d.get("curveSol"), d.get("graduated"), d.get("buyers") or 0, d.get("solIn") or 0, d.get("creatorSoldPct") or 0))
px = lambda r: FULL if r[1] else cap(r[0])
def net(pi, po, size=0.5, fee=0.0125, tip=0.002):
    si = size / max(1, (pi * 32.19) ** .5); so = size / max(1, (po * 32.19) ** .5)
    return ((size - tip) * (po / pi) * (1 - si) / (1 + so) * (1 - fee) * (1 - fee) - tip) / size - 1
wk = lambda t: datetime.datetime.utcfromtimestamp((t // 604800000) * 604800000 / 1000).strftime("%m-%d")
for ent, ex in ((2, 5), (2, 3), (3, 5)):
    R = []
    for m in M.values():
        a = m.get(ent)
        if not a or a[1] or not a[0] or a[2] < 10 or a[3] < 5 or a[4] >= 1: continue
        b = m.get(ex)
        R.append((m["t"], net(px(a), px(b)) if b else -0.6, px(a)))
    v = sorted(r[1] for r in R); n = len(v); top = v[: int(n * .99)]
    print(f"\nbuy min {ent} sell min {ex}: {n} trades, mean {100*sum(v)/n:.1f}%, median {100*statistics.median(v):.1f}%, won {100*sum(x>0 for x in v)/n:.0f}%, mean without top 1% {100*sum(top)/len(top):.1f}%")
    W = {}
    for r in R: W.setdefault(wk(r[0]), []).append(r[1])
    print("  weeks:", " ".join(f"{k}:{100*sum(x)/len(x):.1f}%/med {100*statistics.median(x):.1f}({len(x)})" for k, x in sorted(W.items())))
    for lo, hi in ((0, 40), (40, 60), (60, 1e9)):
        s = [r[1] for r in R if lo <= r[2] < hi]
        if s: print(f"  entry cap {lo}-{hi} SOL: {len(s)} mean {100*sum(s)/len(s):.1f}% median {100*statistics.median(s):.1f}%")
