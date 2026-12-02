import sys
import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.metrics import roc_auc_score
from features import build

d, f = build(sys.argv[1])
f = f.astype(float)
cut = pd.Timestamp("2026-11-26").date()
# leave the last ~2 days out: their peaks are still forming
last = pd.Timestamp("2026-12-01").date()
tr = d.day < cut
te = (d.day >= cut) & (d.day < last)
f = f[[c for c in f.columns if f.loc[tr, c].nunique(dropna=True) > 1]]
print(f"features: {f.shape[1]}")
print(f"{len(d)} launches; train {tr.sum()} (13-25 Nov), test {te.sum()} (26-30 Nov)")
for y in ["y2", "y3", "y5"]:
    print(f"\n{y}: base train {d.loc[tr, y].mean():.4f} test {d.loc[te, y].mean():.4f}")
    m = HistGradientBoostingClassifier(max_iter=400, learning_rate=0.05, max_leaf_nodes=31, min_samples_leaf=100, l2_regularization=1.0, random_state=1)
    m.fit(f[tr], d.loc[tr, y])
    p = m.predict_proba(f[te])[:, 1]
    yt = d.loc[te, y].values
    print(f"  AUC {roc_auc_score(yt, p):.3f}")
    days = d.loc[te, "day"].nunique()
    order = np.argsort(-p)
    for per_day in (5, 10, 20, 50, 100):
        k = per_day * days
        print(f"  top {per_day}/day ({k}): hit {yt[order[:k]].mean():.3f}  ({yt[order[:k]].mean() / max(yt.mean(), 1e-9):.1f}x base)")
