"""
Odds for a coin past its first hour: at 1, 2, 4, 8 and 12 hours old and still trading, the chance that a one-minute
candle closes at 2x the price or more within the next 12 hours. Trained on the Odds Lab's CoinGecko minute candles
(lab.db holds each launch's first 24 hours), checked on later launches.

A close, not a high: one wick in a thin pool is not a 2x anybody could sell. The price is the next candle's close, a
minute or more after the read. Features use only candles before the read, so the node can compute them live.

The split is by launch time with a day left out between the parts, so no outcome in one part overlaps the next:
train, then calibrate, then test. The bar is set here, before the result: see PASS.

    python scripts/model/old_coin.py lab.db
"""

import math
import sqlite3
import sys
from bisect import bisect_left
from itertools import groupby

import numpy as np
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import brier_score_loss, roc_auc_score
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

AGES_H = [1, 2, 4, 8, 12]
HORIZON_S = 12 * 3600
TARGET = 2.0
MIN_CAP_USD, MAX_CAP_USD = 5_000, 50_000_000
MIN_VOL_1H = 500
IDLE_S = 30 * 60
DAY = 86_400
# AUC on the test, in each half of it, and the widest gap between said and happened in a band of 100+ reads.
PASS = {"auc": 0.65, "half_auc": 0.62, "gap": 0.05}
BANDS = [0, 0.02, 0.05, 0.1, 0.15, 0.2, 0.3, 0.5, 1.01]
FEATURES = ["age_h", "log_cap", "from_peak", "peak_age", "ret15", "ret60", "log_vol15", "log_vol60", "log_vol_all", "vol_share60", "turnover60", "active60", "volat60", "range60", "buyers5"]


def rows_of(mint, born, buyers5, cs):
    ts = [c[0] for c in cs]
    for age in AGES_H:
        t = born + age * 3600
        i = bisect_left(ts, t - 59)  # a candle is known once its minute is over
        if not i or t - ts[i - 1] > IDLE_S:
            continue
        past = cs[:i]
        cap = past[-1][4]
        hour = cs[bisect_left(ts, t - 3600):i]
        v60 = sum(c[5] for c in hour)
        if not MIN_CAP_USD <= cap <= MAX_CAP_USD or v60 < MIN_VOL_1H:
            continue
        j = bisect_left(ts, t + 60)
        # No later trade is a coin that died, not a row to drop: it stays in as a miss.
        entry = cs[j][4] if j < len(cs) else cap
        hit = any(c[4] >= entry * TARGET for c in cs[j + 1:] if c[0] <= t + HORIZON_S)
        peak_t, peak = max(((c[0], c[4]) for c in past), key=lambda x: x[1])
        v15 = sum(c[5] for c in hour if c[0] >= t - 900)
        vall = sum(c[5] for c in past)

        def back(s):
            k = bisect_left(ts, t - s)
            ref = cs[k - 1][4] if k else cs[0][1]
            return max(-5.0, min(5.0, math.log(cap / ref))) if ref > 0 else 0.0

        closes = [c[4] for c in hour if c[4] > 0]
        rets = np.diff(np.log(closes)) if len(closes) > 2 else np.zeros(1)
        yield [
            age, math.log(cap), math.log(cap / peak), (t - peak_t) / (age * 3600), back(900), back(3600),
            math.log1p(v15), math.log1p(v60), math.log1p(vall), v60 / max(vall, 1), math.log1p(v60 / cap), len(hour),
            float(np.std(rets)), math.log(max(closes) / min(closes)) if closes else 0.0, math.log1p(buyers5),
        ], int(hit), born, mint


def load(path):
    db = sqlite3.connect(path)
    coins = {m: (c // 1000, b) for m, c, b in db.execute("SELECT mint, created_at, buyers5 FROM lab_coins WHERE status = 'read' AND read_at >= created_at + 86400000")}
    out = []
    for mint, g in groupby(db.execute("SELECT mint, t, o, h, l, c, v FROM lab_candles ORDER BY mint, t"), key=lambda r: r[0]):
        if mint in coins:
            out.extend(rows_of(mint, *coins[mint], [r[1:] for r in g]))
    return out


logit = lambda p: np.log(np.clip(p, 1e-4, 1 - 1e-4) / (1 - np.clip(p, 1e-4, 1 - 1e-4))).reshape(-1, 1)


def main():
    rows = load(sys.argv[1])
    X, y, born = np.array([r[0] for r in rows], float), np.array([r[1] for r in rows]), np.array([r[2] for r in rows])
    mints = np.array([r[3] for r in rows])
    print(f"{len(rows)} reads of {len(set(mints))} coins, {y.mean():.1%} did {TARGET:g}x in 12 h")
    for a in AGES_H:
        m = X[:, 0] == a
        print(f"  {a:>2} h: {m.sum():>5} reads, {y[m].mean() if m.any() else 0:.1%}")
    lo, hi = born.min(), born.max()
    a, b = lo + (hi - lo) * 0.5, lo + (hi - lo) * 0.7
    tr, ca, te = born < a - DAY / 2, (born >= a + DAY / 2) & (born < b), born >= b + DAY
    print(f"train {tr.sum()}, calibrate {ca.sum()}, test {te.sum()} reads over {(hi - lo) / DAY:.1f} days")
    mid = np.median(born[te])
    models = {
        "logistic": make_pipeline(StandardScaler(), LogisticRegression(C=0.3, max_iter=2000)),
        "boosting": HistGradientBoostingClassifier(max_depth=3, learning_rate=0.05, max_iter=200, min_samples_leaf=60, l2_regularization=5, random_state=1),
    }
    yt = y[te]
    for k in ("log_cap", "from_peak", "ret60", "log_vol60", "volat60"):
        s = roc_auc_score(yt, X[te][:, FEATURES.index(k)])
        print(f"  {k} alone: AUC {max(s, 1 - s):.3f}")
    for name, model in models.items():
        model.fit(X[tr], y[tr])
        cal = LogisticRegression(C=1e6).fit(logit(model.predict_proba(X[ca])[:, 1]), y[ca])
        p = cal.predict_proba(logit(model.predict_proba(X[te])[:, 1]))[:, 1]
        auc = roc_auc_score(yt, p)
        halves = [roc_auc_score(yt[h], p[h]) for h in (born[te] < mid, born[te] >= mid)]
        # Resampled by coin: a coin's five reads are not five independent ones.
        rng, ids = np.random.default_rng(1), {}
        for i, m in enumerate(mints[te]):
            ids.setdefault(m, []).append(i)
        groups = list(ids.values())
        boot = []
        for _ in range(300):
            ix = np.concatenate([groups[k] for k in rng.integers(0, len(groups), len(groups))])
            if 0 < yt[ix].sum() < len(ix):
                boot.append(roc_auc_score(yt[ix], p[ix]))
        brier, flat = brier_score_loss(yt, p), brier_score_loss(yt, np.full(len(yt), y[ca].mean()))
        print(f"\n{name}: AUC {auc:.3f} (95% {np.percentile(boot, 2.5):.3f} to {np.percentile(boot, 97.5):.3f}), halves {halves[0]:.3f} / {halves[1]:.3f}, Brier {brier:.4f} vs {flat:.4f} flat")
        for a_ in AGES_H:
            m = X[te][:, 0] == a_
            if 0 < yt[m].sum() < m.sum():
                print(f"  {a_:>2} h: AUC {roc_auc_score(yt[m], p[m]):.3f}, said {p[m].mean():.1%}, happened {yt[m].mean():.1%}, {m.sum()} reads")
        gap = 0.0
        for f, t in zip(BANDS, BANDS[1:]):
            m = (p >= f) & (p < t)
            if not m.any():
                continue
            h = [yt[m & s].mean() if (m & s).any() else float("nan") for s in (born[te] < mid, born[te] >= mid)]
            if m.sum() >= 100:
                gap = max(gap, abs(p[m].mean() - yt[m].mean()))
            print(f"  {f:.0%} to {min(t, 1):.0%}: said {p[m].mean():.1%}, happened {yt[m].mean():.1%} ({h[0]:.1%} / {h[1]:.1%}), {m.sum()} reads")
        ok = auc >= PASS["auc"] and min(halves) >= PASS["half_auc"] and gap <= PASS["gap"]
        print(f"  widest gap {gap:.1%} -> {'PASS' if ok else 'FAIL'}")


if __name__ == "__main__":
    main()
