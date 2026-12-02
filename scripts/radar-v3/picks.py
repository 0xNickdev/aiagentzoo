"""Fits on 13-25 Nov, scores 26 Nov - 1 Dec, writes the top picks per day and a random sample of live launches."""
import json, sys
import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingClassifier
from features import build

d, f = build(sys.argv[1])
f = f.astype(float)
# fold: train before `split`, test from `split` up to `end` (both dates inclusive of start)
split = pd.Timestamp(sys.argv[3] if len(sys.argv) > 3 else "2026-11-26").date()
end = pd.Timestamp(sys.argv[4] if len(sys.argv) > 4 else "2026-12-01").date()
tr = d.day < split
te = (d.day >= split) & (d.day <= end)
cols = [c for c in f.columns if f.loc[tr, c].nunique(dropna=True) > 1]
m = HistGradientBoostingClassifier(max_iter=400, learning_rate=0.05, max_leaf_nodes=31, min_samples_leaf=100, l2_regularization=1.0, random_state=1)
m.fit(f.loc[tr, cols], d.loc[tr, "y2"])
t = d[te].copy()
t["p"] = m.predict_proba(f.loc[te, cols])[:, 1]
out = []
for day, g in t.groupby("day"):
    top = g.sort_values("p", ascending=False).head(20)
    for rank, (_, r) in enumerate(top.iterrows()):
        out.append({"mint": r.mint, "createdAt": int(r.createdAt), "cap5": float(r.cap5), "p": float(r.p), "rank": rank, "group": "model", "y2": int(r.y2), "day": str(day)})
    alive = g[g.m5_buyers >= 20].sample(min(15, len(g)), random_state=1)
    for _, r in alive.iterrows():
        out.append({"mint": r.mint, "createdAt": int(r.createdAt), "cap5": float(r.cap5), "p": float(r.p), "rank": -1, "group": "random20", "y2": int(r.y2)})
json.dump(out, open(sys.argv[2], "w"))
print(len(out), "rows;", sum(o["group"] == "model" for o in out), "model picks")
