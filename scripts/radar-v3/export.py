"""
Fits the radar v3 model on every launch whose outcome has had time to settle and writes it as plain trees for the
node (apps/node/src/chain/radar-v3.json), with the cut that keeps about `per_day` launches a day on the last week,
and a few rows with their scores so the TypeScript evaluator can be checked against this one.

    python export.py radar-ds.csv out.json [per_day]
"""
import json, sys
import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingClassifier
from features import build

d, f = build(sys.argv[1])
f = f.astype(float)
per_day = int(sys.argv[3]) if len(sys.argv) > 3 else 20
settled = d.day <= pd.Timestamp("2026-11-30").date()
# Exactly the features the out-of-time checks used: present before 26 Nov (volume, fees, the largest buy and calls were
# added to the marks on 26 Nov and were never in a checked fit).
early = d.day < pd.Timestamp("2026-11-26").date()
cols = [c for c in f.columns if f.loc[early, c].nunique(dropna=True) > 1]
m = HistGradientBoostingClassifier(max_iter=400, learning_rate=0.05, max_leaf_nodes=31, min_samples_leaf=100, l2_regularization=1.0, random_state=1)
m.fit(f.loc[settled, cols], d.loc[settled, "y2"])
last = d.day >= pd.Timestamp("2026-11-24").date()
raw = m.decision_function(f.loc[last & settled, cols])
days = d.loc[last & settled, "day"].nunique()
cut = float(np.sort(raw)[-per_day * days])
strong = float(np.sort(raw)[-5 * days])
trees = []
for it in m._predictors:
    nodes = it[0].nodes
    trees.append([[int(n["feature_idx"]), min(float(n["num_threshold"]), 1.7976931348623157e308), int(n["left"]), int(n["right"]), float(n["value"]), int(n["is_leaf"]), int(n["missing_go_to_left"])] for n in nodes])
sample = f.loc[last & settled, cols].head(5)
out = {
    "fit": "2026-12-02",
    "target": "cap after minute five reaches 2x the minute-five curve cap",
    "trainedOn": int(settled.sum()),
    "features": cols,
    "baseline": float(np.ravel(m._baseline_prediction)[0]),
    "trees": trees,
    "cut": cut,
    "strongCut": strong,
    "perDay": per_day,
    "check": [{"x": [None if pd.isna(v) else float(v) for v in row], "raw": float(r)} for row, r in zip(sample.values, m.decision_function(sample))],
}
json.dump(out, open(sys.argv[2], "w"), allow_nan=False)
print(f"{len(cols)} features, {len(trees)} trees, cut {cut:.3f} for ~{per_day}/day; trained on {settled.sum()} launches")
print(cols)
