"""
Odds, second layer: the minute-five odds on each line recalibrated on CoinGecko outcomes from the Odds Lab, with the
SOL traded by minute five added (the strongest signal the regrade found that the odds did not use).

Per line: P(pass) = sigmoid(a + b * logit(p_old) + c * log1p(vol5) * has + d * has), where vol5 is SOL in plus out by
minute five from our minute-five mark and `has` says the mark exists (small launches have none). Fitted on the older
70% of launches, checked on the newer 30%, then refitted on all of them for the node.

    python scripts/model/odds_volume.py lab.db
"""

import json
import math
import sqlite3
import sys

import numpy as np
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import brier_score_loss, log_loss, roc_auc_score

LINES = [85, 300, 700, 1400]


def logit(p):
    p = min(max(p, 1e-4), 1 - 1e-4)
    return math.log(p / (1 - p))


def load(path):
    db = sqlite3.connect(path)
    rows = db.execute(
        "SELECT c.created_at, c.p, c.buyers5, c.sol_usd, c.peak_usd, m.sol_in, m.sol_out FROM lab_coins c LEFT JOIN lab_marks m USING (mint) WHERE c.status IN ('read','missing') ORDER BY c.created_at"
    ).fetchall()
    out = []
    for created, p, b5, sol_usd, peak, si, so in rows:
        ps = (json.loads(p) + [0, 0, 0, 0])[:4]
        has = 1.0 if si is not None else 0.0
        vol = (si or 0) + (so or 0)
        out.append({"t": created, "p": ps, "w": 1.0 if b5 >= 10 else 10.0, "has": has, "lv": math.log1p(vol) * has, "peak_sol": (peak or 0) / sol_usd})
    return out


def X(rows, k):
    return np.array([[logit(r["p"][k]), r["lv"], r["has"]] for r in rows])


def main():
    rows = load(sys.argv[1])
    cut = int(len(rows) * 0.7)
    tr, te = rows[:cut], rows[cut:]
    print(f"{len(rows)} graded launches, {sum(r['has'] for r in rows):.0f} with a minute-five mark; train {len(tr)} / test {len(te)} by launch time")
    final = []
    for k, line in enumerate(LINES):
        y = lambda rs: np.array([1 if r["peak_sol"] >= line else 0 for r in rs])
        w = lambda rs: np.array([r["w"] for r in rs])
        m = LogisticRegression(C=10.0, max_iter=2000)
        m.fit(X(tr, k), y(tr), sample_weight=w(tr))
        p_new = m.predict_proba(X(te, k))[:, 1]
        p_old = np.array([r["p"][k] for r in te])
        yt, wt = y(te), w(te)
        print(f"\nline {line} SOL: {yt.sum()} passed in test")
        print(f"  AUC old {roc_auc_score(yt, p_old, sample_weight=wt):.3f} -> new {roc_auc_score(yt, p_new, sample_weight=wt):.3f}")
        print(f"  log loss old {log_loss(yt, np.clip(p_old, 1e-4, 1 - 1e-4), sample_weight=wt):.4f} -> new {log_loss(yt, p_new, sample_weight=wt):.4f}; Brier old {brier_score_loss(yt, p_old, sample_weight=wt):.4f} -> new {brier_score_loss(yt, p_new, sample_weight=wt):.4f}")
        order = np.argsort(p_new)
        top = order[-max(1, len(order) // 20):]
        print(f"  top 5% by new: said {p_new[top].mean():.3f}, happened {np.average(yt[top], weights=wt[top]):.3f}; by old the same coins said {p_old[top].mean():.3f}")
        for lo, hi in [(0, 0.01), (0.01, 0.05), (0.05, 0.2), (0.2, 1.01)]:
            sel = (p_new >= lo) & (p_new < hi)
            if sel.sum():
                print(f"  new {lo:.2f}-{min(hi, 1):.2f}: {sel.sum()} coins, said {np.average(p_new[sel], weights=wt[sel]):.3f}, happened {np.average(yt[sel], weights=wt[sel]):.3f}")
        mf = LogisticRegression(C=10.0, max_iter=2000)
        mf.fit(X(rows, k), y(rows), sample_weight=w(rows))
        final.append({"capSol": line, "a": round(float(mf.intercept_[0]), 4), "b": round(float(mf.coef_[0][0]), 4), "c": round(float(mf.coef_[0][1]), 4), "d": round(float(mf.coef_[0][2]), 4)})
    print("\nfitted on all, for odds.ts:")
    print(json.dumps(final))


if __name__ == "__main__":
    main()
