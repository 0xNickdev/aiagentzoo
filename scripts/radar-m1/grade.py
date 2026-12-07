"""
Grade the picks from score.py with the study's Lab trade rules (Lab DEFAULT_STRATEGY, after costs):
entry at the minute-1 candle, and the same picks entered 30 s and 60 s later. Series and non-series are
reported apart: series = ticker (symbol) launched 5+ times among the Lab's read coins, as in the study.
Run it on a lab.db snapshot taken at least a day after the window ends, so every pick has its 360-minute hold.

usage: python grade.py LAB_DB PICKS_JSON
"""
import argparse, collections, json
import numpy as np
import common as C

ENTRIES = [(1.0, "minute 1"), (1.5, "+30 s"), (2.0, "+60 s")]

ap = argparse.ArgumentParser()
ap.add_argument("lab_db"); ap.add_argument("picks")
a = ap.parse_args()
P = json.load(open(a.picks))
lab = C.Lab(a.lab_db)
cnt = collections.Counter(lab.symbol.values())


def stats(r):
    r = np.asarray([x for x in r if x is not None], float)
    if not len(r): return "n=0"
    return f"n={len(r)} mean={r.mean()*100:+.1f}% win={np.mean(r > 0)*100:.0f}% median={np.median(r)*100:+.1f}%"


picks = P["picks"]
miss = [p for p in picks if p["mint"] not in lab.coins]
picks = [p for p in picks if p["mint"] in lab.coins]
for p in picks:
    p["series"] = cnt[lab.symbol[p["mint"]]] >= 5
    p["r"] = {lbl: C.trade(lab, p["mint"], m) for m, lbl in ENTRIES}

print(f"model {P['model_sha256'][:16]}..  window {P['from']} .. {P['to']}  scored {P['n_scored']}  picks {len(P['picks'])}"
      + (f"  (not in this lab.db: {len(miss)})" if miss else ""))
base = [C.trade(lab, m, 1.0) for m in P["scored_mints"]]
print(f"baseline, every scored launch at minute 1: {stats(base)}")
for name, sel in (("ALL picks", lambda p: True), ("series (ticker 5+ launches)", lambda p: p["series"]),
                  ("non-series", lambda p: not p["series"])):
    grp = [p for p in picks if sel(p)]
    print(f"\n{name}: {len(grp)} picks")
    for _, lbl in ENTRIES:
        print(f"  entry {lbl:9s} {stats([p['r'][lbl] for p in grp])}")
days = sorted({p["launched"][:10] for p in picks})
print("\nby day (entry minute 1 / +60 s):")
for d in days:
    g = [p for p in picks if p["launched"][:10] == d]
    print(f"  {d}  {stats([p['r']['minute 1'] for p in g])}  |  {stats([p['r']['+60 s'] for p in g])}")
top = collections.Counter(lab.symbol[p["mint"]] for p in picks).most_common(8)
print("\ntop tickers among picks:", top)
print("no entry = no candle at the entry time or cap under 30 SOL; such picks are left out of n.")
