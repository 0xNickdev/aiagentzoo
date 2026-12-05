"""
The odds' curve layer (odds.ts CURVE, fromHere): one logistic per line, pooled over checkpoints 10/15/20/30 min (log
minute as a feature), raw coefficients so odds.ts applies them as sigmoid(w . x). Prints the out-of-time checks (fit
before 2 Dec 12:00 UTC, test after, and the reverse), the coefficients fitted on all, and three check vectors that
test/odds-layer.test.ts holds odds.ts to.
    python scripts/model/odds_curve.py lab.db        (odds_curve_study.py: the per-checkpoint study, same data)
"""
import json, math, sys
import numpy as np
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import roc_auc_score, brier_score_loss
sys.path.insert(0, __import__("os").path.dirname(__file__))
from odds_curve_study import load, rows_at, logit, LINES, CUT, trade, mean_ci

coins, cands = load(sys.argv[1])
rows = []
for T in (10, 15, 20, 30):
    for r in rows_at(coins, cands, T):
        r["T"] = T
        rows.append(r)
NAMES = ["lp5", "logCap", "logRise5", "logOffHigh", "quietMin", "logMinTraded", "recent5", "logT"]


def feats(r, k):
    f = r["f"]
    return [logit(r["lp"][k]), f[0], f[1], f[2], f[3], f[4], f[5], math.log(r["T"])]


final = []
for k, L in enumerate(LINES):
    rs = [r for r in rows if r["maxprior"] < L]
    X = np.array([feats(r, k) for r in rs])
    y = np.array([1 if r["peak"] >= L else 0 for r in rs])
    base = np.array([r["lp"][k] for r in rs])
    tt = np.array([r["t"] for r in rs])
    TT = np.array([r["T"] for r in rs])
    for name, tr, te in [("fit early/test late", tt < CUT, tt >= CUT), ("fit late/test early", tt >= CUT, tt < CUT)]:
        m = LogisticRegression(C=1.0, max_iter=5000).fit(X[tr], y[tr])
        p = m.predict_proba(X[te])[:, 1]
        # calibration slope: logistic of y on logit(p)
        cs = LogisticRegression(C=1e6, max_iter=2000).fit(np.log(np.clip(p, 1e-6, 1 - 1e-6) / (1 - np.clip(p, 1e-6, 1 - 1e-6))).reshape(-1, 1), y[te]).coef_[0][0]
        cs0 = LogisticRegression(C=1e6, max_iter=2000).fit(np.array([logit(v) for v in base[te]]).reshape(-1, 1), y[te]).coef_[0][0]
        per = " ".join(f"T{t}:{roc_auc_score(y[te][TT[te]==t], base[te][TT[te]==t]):.2f}->{roc_auc_score(y[te][TT[te]==t], p[TT[te]==t]):.2f}" for t in (10, 15, 20, 30) if 0 < y[te][TT[te]==t].sum() < (TT[te]==t).sum())
        print(f"L{L:4d} {name}: n {te.sum()} pos {y[te].sum()}  AUC {roc_auc_score(y[te], base[te]):.3f} -> {roc_auc_score(y[te], p):.3f}  Brier {brier_score_loss(y[te], base[te]):.4f} -> {brier_score_loss(y[te], p):.4f}  calib slope {cs0:.2f} -> {cs:.2f}  [{per}]")
        hi = p >= 0.3
        if hi.sum():
            print(f"      said >= 0.30: n {hi.sum()} said {p[hi].mean():.2f} got {y[te][hi].mean():.2f}; odds5 said >= 0.30: n {(base[te]>=0.3).sum()} said {base[te][base[te]>=0.3].mean():.2f} got {y[te][base[te]>=0.3].mean():.2f}")
        if k == 0:
            idx = np.where(te)[0]
            thr = np.quantile(m.predict_proba(X[tr])[:, 1], 0.9)
            thr0 = np.quantile(base[tr], 0.9)
            a = [trade(rs[j]["cs"], rs[j]["born"], rs[j]["sol_usd"], rs[j]["T"]) for j in idx[p >= thr]]
            b = [trade(rs[j]["cs"], rs[j]["born"], rs[j]["sol_usd"], rs[j]["T"]) for j in idx[base[te] >= thr0]]
            print(f"      trades (entry at the checkpoint) top10% curve: {mean_ci([x for x in a if x is not None])}")
            print(f"      trades (entry at the checkpoint) top10% odds5: {mean_ci([x for x in b if x is not None])}")
    m = LogisticRegression(C=1.0, max_iter=5000).fit(X, y)
    final.append({"capSol": L, "b0": round(float(m.intercept_[0]), 4), **{n: round(float(w), 4) for n, w in zip(NAMES, m.coef_[0])}})
    print(f"      fitted on all: n {len(y)} pos {y.sum()}")
print(json.dumps(final))

# Check vectors: three rows of the data with the 300 SOL line's prediction, for the node test.
ms = []
for k, L in enumerate(LINES):
    rs = [r for r in rows if r["maxprior"] < L]
    X = np.array([feats(r, k) for r in rs])
    y = np.array([1 if r["peak"] >= L else 0 for r in rs])
    ms.append(LogisticRegression(C=1.0, max_iter=5000).fit(X, y))
for r in rows[:: max(1, len(rows) // 3)][:3]:
    print(json.dumps({"shown": [round(v, 6) for v in r["lp"]], "minute": r["T"], "capSol": r["cap"], "cap5Sol": r["cap5"], "highSol": r["maxprior"], "quietMin": r["f"][3], "minutesTraded": int(round(math.expm1(r["f"][4]))), "recent5": r["f"][5],
                      "p": [float(ms[k].predict_proba(np.array([feats(r, k)]))[0, 1]) for k in range(4)]}))
