"""
"From here, which comes first": a model of what a pump.fun launch does next, trained on CoinGecko onchain minute
candles from the Odds Lab (lab.db), checked out of time.

For every launch and every checkpoint (5, 10, 15, 20, 30, 45, 60, 90, 120 minutes after launch) where the coin is
still trading, it asks: buying a minute later at the next candle's close, with slippage, does the price reach +50%
(or +25%) before it falls 30% (or 20%), within six hours? A candle that touches both counts as the loss.

Features use only candles up to the checkpoint plus our minute-five odds, so the same model can run live on the
node's own one-minute bars.

    python scripts/model/next_move.py lab.db [--export model.json]
"""

import json
import math
import sqlite3
import sys
from collections import defaultdict

import numpy as np
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import roc_auc_score
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

CHECKS = [5, 10, 15, 20, 30, 45, 60, 90, 120]
HORIZON_MIN = 360
SIZE_SOL = 0.5
FEE = 0.01
TARGETS = {"up50": (1.5, 0.7), "up25": (1.25, 0.8)}
FEATURES = [
    "age_min", "log_cap", "cap_sol", "x_from5", "x_from_peak", "max_dd", "ret1", "ret3", "ret5", "ret10",
    "log_vol1", "log_vol5", "log_vol10", "log_vol_all", "vol_accel", "active10", "green10", "volat10", "n_min",
    "above_curve", "p0", "p1", "p2", "p3", "cap5_sol", "buyers5", "hour",
]


def load(path):
    db = sqlite3.connect(path)
    coins = db.execute("SELECT mint, created_at, p, cap5_sol, buyers5, sol_usd FROM lab_coins WHERE status = 'read'").fetchall()
    candles = defaultdict(list)
    for mint, t, o, h, l, c, v in db.execute("SELECT mint, t, o, h, l, c, v FROM lab_candles ORDER BY mint, t"):
        candles[mint].append((t, o, h, l, c, v))
    return coins, candles


def first_touch(cs, i0, entry, up, down, until):
    """1 if a later candle's high reaches entry*up before a low reaches entry*down, 0 if the stop comes first or time runs out."""
    for t, o, h, l, c, v in cs[i0:]:
        if t > until:
            return 0, None
        if l <= entry * down:
            return 0, down
        if h >= entry * up:
            return 1, up
    return 0, None


def exit_value(cs, i0, entry, up, down, until):
    """What one unit bought at entry is worth when the first of target, stop or timeout happens."""
    last = entry
    for t, o, h, l, c, v in cs[i0:]:
        if t > until:
            break
        if l <= entry * down:
            return down
        if h >= entry * up:
            return up
        last = c
    return last / entry


def rows_of(coin, cs):
    mint, created_ms, p, cap5_sol, buyers5, sol_usd = coin
    born = created_ms // 1000
    ps = (json.loads(p) + [0, 0, 0, 0])[:4]
    out = []
    for m in CHECKS:
        t = born + m * 60
        past = [x for x in cs if x[0] < t]
        if not past or t - past[-1][0] > 600:  # no trade in the last ten minutes: the coin is not trading
            continue
        cap = past[-1][4]
        cap_sol = cap / sol_usd
        if cap_sol < 30:  # under the curve's start: nothing left to buy into
            continue
        later = [i for i, x in enumerate(cs) if x[0] >= t + 60]
        if not later:
            continue
        i0 = later[0]
        raw = cs[i0][4]
        depth = max(1.0, math.sqrt(max(raw / sol_usd, 1) * 32.19))
        entry = raw * (1 + SIZE_SOL / depth)
        peak = max(x[2] for x in past)
        trough_after_peak = min(x[3] for x in past[[x[2] for x in past].index(peak):])

        def back(k):
            ref = [x for x in past if x[0] <= t - k * 60]
            return cap / ref[-1][4] - 1 if ref and ref[-1][4] > 0 else 0.0

        def vol(k):
            return sum(x[5] for x in past if x[0] >= t - k * 60)

        last10 = [x for x in past if x[0] >= t - 600]
        rets = [math.log(b[4] / a[4]) for a, b in zip(last10, last10[1:]) if a[4] > 0 and b[4] > 0]
        cap5 = next((x[4] for x in reversed(cs) if x[0] < born + 300), None)
        v5, v10 = vol(5), vol(10)
        until = cs[i0][0] + HORIZON_MIN * 60
        row = {
            "mint": mint, "created": created_ms, "check": m,
            "age_min": m, "log_cap": math.log(cap), "cap_sol": cap_sol,
            "x_from5": cap / cap5 if cap5 else 1.0, "x_from_peak": cap / peak, "max_dd": 1 - trough_after_peak / peak,
            "ret1": back(1), "ret3": back(3), "ret5": back(5), "ret10": back(10),
            "log_vol1": math.log1p(vol(1)), "log_vol5": math.log1p(v5), "log_vol10": math.log1p(v10), "log_vol_all": math.log1p(vol(10_000)),
            "vol_accel": v5 / max(v10 - v5, 1.0), "active10": len(last10), "green10": sum(1 for x in last10 if x[4] >= x[1]) / max(len(last10), 1),
            "volat10": float(np.std(rets)) if len(rets) > 1 else 0.0, "n_min": len(past), "above_curve": 1.0 if cap_sol > 85 else 0.0,
            "p0": ps[0], "p1": ps[1], "p2": ps[2], "p3": ps[3], "cap5_sol": cap5_sol or 0.0, "buyers5": buyers5,
            "hour": (born // 3600) % 24,
        }
        for k, (up, down) in TARGETS.items():
            row[k], _ = first_touch(cs, i0 + 1, entry, up, down, until)
            # Net of the fee both ways and slippage out (in is already in the entry).
            row[k + "_net"] = exit_value(cs, i0 + 1, entry, up, down, until) * (1 - FEE) ** 2 / (1 + SIZE_SOL / depth) - 1
        out.append(row)
    return out


def main():
    path = sys.argv[1]
    coins, candles = load(path)
    rows = [r for coin in coins for r in rows_of(coin, candles.get(coin[0], []))]
    rows.sort(key=lambda r: r["created"])
    mints = sorted({(r["created"], r["mint"]) for r in rows})
    cut = mints[int(len(mints) * 0.7)][0]
    train = [r for r in rows if r["created"] < cut]
    test = [r for r in rows if r["created"] >= cut]
    X = lambda rs: np.array([[r[f] for f in FEATURES] for r in rs], dtype=float)
    print(f"{len(coins)} launches, {len(rows)} checkpoints still trading; train {len(train)} / test {len(test)} (split by launch time)")
    out = {}
    for k in TARGETS:
        y_tr = np.array([r[k] for r in train])
        y_te = np.array([r[k] for r in test])
        gb = HistGradientBoostingClassifier(max_iter=300, learning_rate=0.05, max_leaf_nodes=15, min_samples_leaf=40, l2_regularization=1.0, random_state=1)
        gb.fit(X(train), y_tr)
        lr = make_pipeline(StandardScaler(), LogisticRegression(max_iter=2000, C=0.3))
        lr.fit(X(train), y_tr)
        p_gb = gb.predict_proba(X(test))[:, 1]
        p_lr = lr.predict_proba(X(test))[:, 1]
        print(f"\n{k}: base rate train {y_tr.mean():.3f} test {y_te.mean():.3f}")
        print(f"  AUC out of time: boosting {roc_auc_score(y_te, p_gb):.3f}, logistic {roc_auc_score(y_te, p_lr):.3f}, minute-5 odds alone {roc_auc_score(y_te, [r['p1'] for r in test]):.3f}")
        # Calibration in deciles of the boosting model's probability.
        order = np.argsort(p_gb)
        print("  decile   said   happened   mean net per trade")
        net = np.array([r[k + "_net"] for r in test])
        for d in range(10):
            idx = order[int(len(order) * d / 10): int(len(order) * (d + 1) / 10)]
            print(f"  {d + 1:>6}  {p_gb[idx].mean():.3f}   {y_te[idx].mean():.3f}      {net[idx].mean() * 100:+.1f}%")
        for th in (0.3, 0.4, 0.5, 0.6):
            sel = p_gb >= th
            if sel.sum():
                print(f"  take every checkpoint with p >= {th}: {sel.sum()} trades, hit {y_te[sel].mean():.2f}, mean net {net[sel].mean() * 100:+.1f}%, median {np.median(net[sel]) * 100:+.1f}%")
        print(f"  take every checkpoint: mean net {net.mean() * 100:+.1f}%")
        by = defaultdict(list)
        for r, p in zip(test, p_gb):
            by[r["check"]].append((p, r[k]))
        print("  AUC by checkpoint: " + ", ".join(f"{m}m {roc_auc_score([y for _, y in v], [p for p, _ in v]):.2f}" for m, v in sorted(by.items()) if len({y for _, y in v}) == 2))
        out[k] = gb
    if "--export" in sys.argv:
        dest = sys.argv[sys.argv.index("--export") + 1]
        json.dump({k: export(gb) for k, gb in out.items()} | {"features": FEATURES, "targets": TARGETS, "sizeSol": SIZE_SOL, "fee": FEE}, open(dest, "w"))
        print(f"\nexported to {dest}")


def export(gb):
    """The boosting model as plain trees for a small evaluator on the node: raw score = baseline + sum of leaf values."""
    trees = []
    for it in gb._predictors:
        nodes = it[0].nodes
        trees.append([[int(n["feature_idx"]), float(n["num_threshold"]), int(n["left"]), int(n["right"]), float(n["value"]), int(n["is_leaf"]), int(n["missing_go_to_left"])] for n in nodes])
    return {"baseline": float(np.ravel(gb._baseline_prediction)[0]), "trees": trees}


if __name__ == "__main__":
    main()
