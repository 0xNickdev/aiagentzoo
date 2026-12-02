"""Same model with and without dev history, two out-of-time folds: AUC and how many of the top picks a day reached 2x / 3x."""
import sys
import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.metrics import roc_auc_score
from features import build, DEV

ds, dev = sys.argv[1], sys.argv[2]
d, f = build(ds, dev)
f = f.astype(float)
base_cols = [c for c in f.columns if c not in DEV and c != "dev_dump_rate"]
for split, end in [("2026-11-21", "2026-11-25"), ("2026-11-26", "2026-11-30")]:
    s, e = pd.Timestamp(split).date(), pd.Timestamp(end).date()
    tr, te = d.day < s, (d.day >= s) & (d.day <= e)
    days = d.loc[te, "day"].nunique()
    for name, cols in [("stream only", base_cols), ("stream + dev history", list(f.columns))]:
        cols = [c for c in cols if f.loc[tr, c].nunique(dropna=True) > 1]
        line = f"{split}..{end}  {name:22s}"
        for y in ("y2", "y3"):
            m = HistGradientBoostingClassifier(max_iter=400, learning_rate=0.05, max_leaf_nodes=31, min_samples_leaf=100, l2_regularization=1.0, random_state=1)
            m.fit(f.loc[tr, cols], d.loc[tr, y])
            p = m.predict_proba(f.loc[te, cols])[:, 1]
            yt = d.loc[te, y].values
            t = d.loc[te].assign(p=p, y=yt)
            top = t.sort_values("p", ascending=False).groupby("day").head(20)
            line += f" | {y} AUC {roc_auc_score(yt, p):.3f} top20/day hit {top.y.mean():.2f}"
        print(line)
