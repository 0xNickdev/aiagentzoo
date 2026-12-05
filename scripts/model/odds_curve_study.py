"""
Item 3: odds conditioned on the curve level at several checkpoints, against the current layered minute-five odds.
Lab coins (CoinGecko minute candles, cap in USD), checkpoints 5/10/15/20/30 min. Population at a checkpoint: launches
still trading (a candle closed in the last 10 min) with cap >= 30 SOL that have not passed the line yet.
Fit on launches before CUT, test on launches after (and the reverse, for stability).
    python scripts/model/odds_curve_study.py lab.db   (trades replay lab-api.ts backtest, checked equal on 62 trades)
"""
import json, math, sqlite3, sys
from collections import defaultdict
import numpy as np
from sklearn.linear_model import LogisticRegression
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.metrics import roc_auc_score, brier_score_loss
from sklearn.preprocessing import StandardScaler
from sklearn.pipeline import make_pipeline

LINES = [85, 300, 700, 1400]
LAYER = [(-1.5152, 0.5181, 0.9173, -3.2725), (-2.0568, 0.5774, 0.942, -3.103), (-1.2651, 0.7573, 0.7822, -2.7253), (-2.1421, 0.6487, 0.7562, -2.1712)]
CHECKS = [5, 10, 15, 20, 30]
CUT = int(sys.argv[2]) if len(sys.argv) > 2 else 1796212800000  # 2 Dec 12:00 UTC


def logit(p):
    p = min(max(p, 1e-4), 1 - 1e-4)
    return math.log(p / (1 - p))


def sig(z):
    return 1 / (1 + math.exp(-z))


def layered(p, k, vol, b5):
    a, b, c, d = LAYER[k]
    has = 1 if b5 >= 10 else 0
    return sig(a + b * logit(p) + c * math.log1p(max(0, vol)) * has + d * has)


def fill_below(level, o, c):
    if o <= level:
        return o
    if c < level:
        return c
    return level


def trade(cs, born, sol_usd, entry_min, size=0.5, fee=1.0, stop=0.4, trail=0.15, hold=360):
    """lab-api.ts backtest, one coin, DEFAULT_STRATEGY."""
    idx = next((i for i, x in enumerate(cs) if x[0] >= born + entry_min * 60), None)
    if idx is None:
        return None
    e = cs[idx]
    entry = e[4]
    cap = entry / sol_usd
    if cap < 30:
        return None
    slip = size / max(1, math.sqrt(cap * 32.19))
    left, got, last, high = 1.0, 0.0, entry, entry
    steps = [[1.5, 0.5], [2.0, 0.5]]
    for x in cs[idx + 1:]:
        t, o, h, l, c = x
        held = (t - e[0]) / 60
        if l <= entry * (1 - stop):
            got += left * fill_below(entry * (1 - stop), o, c) / entry
            left = 0
            break
        for st in steps:
            if left > 0 and h >= entry * st[0] and st[1] > 0:
                part = min(left, st[1])
                got += part * st[0]
                left -= part
                st[1] = 0
        if trail and left > 0 and high > entry:
            level = high * (1 - trail)
            if level > entry * (1 - stop) and l <= level:
                got += left * fill_below(level, o, c) / entry
                left = 0
                break
        high = max(high, h)
        last = c
        if held >= hold:
            break
    if left > 0:
        got += left * last / entry
    net = got * (1 - slip) * (1 - fee / 100) / (1 + slip) * (1 - fee / 100)
    return (net - 1) * 100


def load(path):
    db = sqlite3.connect(path)
    coins = db.execute("SELECT c.mint, c.created_at, c.p, c.buyers5, c.sol_usd, c.cap5_sol, m.sol_in, m.sol_out FROM lab_coins c LEFT JOIN lab_marks m USING (mint) WHERE c.status IN ('read','missing')").fetchall()
    cands = defaultdict(list)
    for mint, t, o, h, l, c in db.execute("SELECT mint, t, o, h, l, c FROM lab_candles ORDER BY mint, t"):
        cands[mint].append((t, o, h, l, c))
    return coins, cands


def rows_at(coins, cands, T):
    out = []
    for mint, created, p, b5, sol_usd, cap5, si, so in coins:
        born = created // 1000
        cs = cands.get(mint, [])
        tcut = born + T * 60
        closed = [x for x in cs if x[0] + 60 <= tcut]
        if not closed:
            continue
        lastc = closed[-1]
        since = (tcut - (lastc[0] + 60)) / 60
        cap_t = lastc[4] / sol_usd
        if since > 10 or cap_t < 30:
            continue
        maxprior = max(x[2] for x in closed) / sol_usd
        fut = [x for x in cs if x[0] >= tcut]
        peak_after = max((x[2] for x in fut), default=0) / sol_usd
        ps = (json.loads(p) + [0, 0, 0, 0])[:4]
        vol = (si or 0) + (so or 0)
        has = 1.0 if si is not None else 0.0
        lp = []
        cap = 1.0
        for k in range(4):
            q = layered(ps[k], k, vol, b5)
            cap = min(cap, q)
            lp.append(cap)
        c5 = cap5 if cap5 else cap_t
        mins_traded = len(closed)
        recent = sum(1 for x in closed if x[0] + 60 > tcut - 300)
        out.append({
            "mint": mint, "t": created, "born": born, "sol_usd": sol_usd, "cs": cs, "lp": lp, "raw": ps,
            "cap": cap_t, "maxprior": maxprior, "peak": peak_after, "cap5": c5,
            "f": [math.log(cap_t), math.log(max(cap_t, 1) / max(c5, 1)), math.log(max(maxprior, cap_t) / cap_t), since, math.log1p(mins_traded), recent, math.log1p(vol) * has, has, math.log1p(b5)],
        })
    return out


def auc(y, p):
    return roc_auc_score(y, p) if 0 < y.sum() < len(y) else float("nan")


def boot_auc_diff(y, a, b, n=300, seed=1):
    rng = np.random.default_rng(seed)
    d = []
    for _ in range(n):
        i = rng.integers(0, len(y), len(y))
        if 0 < y[i].sum() < len(i):
            d.append(roc_auc_score(y[i], a[i]) - roc_auc_score(y[i], b[i]))
    d = np.sort(d)
    return d[int(0.05 * len(d))], d[int(0.95 * len(d))]


def bands(y, p):
    s = []
    for lo, hi in [(0, 0.05), (0.05, 0.15), (0.15, 0.3), (0.3, 0.5), (0.5, 1.01)]:
        m = (p >= lo) & (p < hi)
        if m.sum() >= 10:
            s.append(f"{lo:.2f}-{min(hi,1):.2f}: n{m.sum()} said {p[m].mean():.2f} got {y[m].mean():.2f}")
    return "; ".join(s)


def mean_ci(xs, seed=3):
    xs = np.array(xs)
    if not len(xs):
        return "no trades"
    rng = np.random.default_rng(seed)
    bs = np.sort([xs[rng.integers(0, len(xs), len(xs))].mean() for _ in range(1000)])
    return f"n {len(xs):4d} mean {xs.mean():6.1f}%  90% {bs[50]:.1f}..{bs[950]:.1f}  won {100*(xs>0).mean():.0f}%"


def main():
    coins, cands = load(sys.argv[1])
    print(f"{len(coins)} graded launches, {len(cands)} with candles; split at {CUT}")
    for T in CHECKS:
        rows = rows_at(coins, cands, T)
        for k, L in enumerate(LINES):
            rs = [r for r in rows if r["maxprior"] < L]
            if len(rs) < 200:
                continue
            X = np.array([[logit(r["lp"][k])] + r["f"] for r in rs])
            y = np.array([1 if r["peak"] >= L else 0 for r in rs])
            base = np.array([r["lp"][k] for r in rs])
            tt = np.array([r["t"] for r in rs])
            for name, tr, te in [("fit early/test late", tt < CUT, tt >= CUT), ("fit late/test early", tt >= CUT, tt < CUT)]:
                if y[tr].sum() < 15 or y[te].sum() < 15:
                    print(f"T{T:2d} L{L:4d} {name}: too few positives ({y[tr].sum()}/{y[te].sum()})")
                    continue
                lr = make_pipeline(StandardScaler(), LogisticRegression(C=1.0, max_iter=3000)).fit(X[tr], y[tr])
                gb = HistGradientBoostingClassifier(max_iter=200, learning_rate=0.05, max_leaf_nodes=15, min_samples_leaf=40, l2_regularization=1.0).fit(X[tr], y[tr])
                # baseline recalibrated on the same train (so calibration is a fair fight): logistic on logit(p5) alone
                bl = LogisticRegression(max_iter=1000).fit(X[tr][:, :1], y[tr])
                pl, pg, pb = lr.predict_proba(X[te])[:, 1], gb.predict_proba(X[te])[:, 1], bl.predict_proba(X[te][:, :1])[:, 1]
                lo, hi = boot_auc_diff(y[te], pl, base[te])
                print(f"T{T:2d} L{L:4d} {name}: n_test {te.sum():5d} pos {y[te].sum():4d} ({y[te].mean():.3f})  AUC odds5 {auc(y[te], base[te]):.3f}  curve-LR {auc(y[te], pl):.3f} (diff 90% {lo:+.3f}..{hi:+.3f})  curve-GB {auc(y[te], pg):.3f}  Brier odds5 {brier_score_loss(y[te], base[te]):.4f} odds5-recal {brier_score_loss(y[te], pb):.4f} LR {brier_score_loss(y[te], pl):.4f}")
                if T in (10, 20) and k in (0, 1):
                    print(f"      bands odds5 : {bands(y[te], base[te])}")
                    print(f"      bands curve : {bands(y[te], pl)}")
                # trades: entry at T, top 10% of the test population by each score (threshold from train quantile)
                if k == 1:
                    for nm, ptr, pte in [("odds5", base[tr], base[te]), ("curve-LR", lr.predict_proba(X[tr])[:, 1], pl)]:
                        thr = np.quantile(ptr, 0.9)
                        pick = [i for i, m in enumerate(np.where(te)[0]) if pte[i] >= thr]
                        res = [trade(rs[j]["cs"], rs[j]["born"], rs[j]["sol_usd"], T) for j in np.where(te)[0][pick]]
                        res = [x for x in res if x is not None]
                        print(f"      trades entry {T} top10% by {nm:8s}: {mean_ci(res)}")
                    allr = [trade(rs[j]["cs"], rs[j]["born"], rs[j]["sol_usd"], T) for j in np.where(te)[0]]
                    print(f"      trades entry {T} every live coin   : {mean_ci([x for x in allr if x is not None])}")


if __name__ == "__main__":
    main()
