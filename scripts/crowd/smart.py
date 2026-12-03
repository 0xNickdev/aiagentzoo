"""
Item 5: do early buys by wallets that were profitable BEFORE the launch predict runners?

Leak rule: a wallet's record at launch time T uses only its coins fully closed before T (last trade < T) that it sold.
Early buyer: first buy in [T, T+300 s], at least 0.1 SOL in.
Outcome: y2 = the cap after minute five reached 2x the minute-five cap (same as radar v3).
"""
import sys
import numpy as np
import pandas as pd
from sklearn.metrics import roc_auc_score

D = "/private/tmp/claude-501/-Users-johnbuz-Desktop-PROJECTS-ZOO/c02ea0b4-b675-4bdb-9b63-30b4a23dc5af/scratchpad"
sys.path.insert(0, "/Users/johnbuz/Desktop/PROJECTS/ZOO/scripts/radar-v3")
from features import build  # noqa: E402

d, f = build(f"{D}/model/radar-ds.csv")
d = d.reset_index(drop=True)
f = f.reset_index(drop=True)
d = d[["mint","createdAt","y2","y3","cap5","x_after5"]].copy()
del f
import gc; gc.collect()
p = pd.read_csv(f"{D}/sw/pnl.csv.gz", dtype={"w": np.int32, "m": np.int32, "i": np.float32, "o": np.float32, "f": np.int64, "l": np.int64})
mints = pd.read_csv(f"{D}/sw/mints.txt", header=None, names=["mint"]).mint
mid = pd.Series(np.arange(len(mints), dtype=np.int32), index=mints.values)
print("ledger rows", len(p))

# --- per wallet, cumulative record over closed + sold coins, ordered by close time
ev = p[(p.o > 0) & (p.i >= 0.05)].copy()
ev["r"] = 0.0
ev["r"] = (ev.o / ev.i - 1).clip(upper=10)
ev["win"] = (ev.o > ev.i).astype(np.int8)
ev["pnl"] = ev.o - ev.i
ev = ev[["w", "l", "r", "win", "pnl"]].rename(columns={"l": "t"})
ev["q"] = -1

import resource
print("ev", len(ev), resource.getrusage(resource.RUSAGE_SELF).ru_maxrss>>20, "MB", flush=True)
d["T"] = (d.createdAt // 1000).astype(np.int64)
d["m"] = mid.reindex(d.mint).fillna(-1).astype(np.int64).values
lid = pd.Series(np.arange(len(d)), index=d.m.values)
lid = lid[lid.index >= 0]
lid = lid[~lid.index.duplicated()]

early = p[p.m.isin(lid.index) & (p.i >= 0.1)].copy()
early["L"] = lid.reindex(early.m).values
early["T"] = d["T"].values[early.L.values]
early = early[(early.f >= early["T"]) & (early.f <= early["T"] + 300)]
print("early buys", len(early), "launches with any", early.L.nunique())

del p; gc.collect()
print("built", resource.getrusage(resource.RUSAGE_SELF).ru_maxrss>>20, "MB", flush=True)
qs = early[["w", "T"]].rename(columns={"T": "t"}).copy()
qs["r"] = 0.0
qs["win"] = 0
qs["pnl"] = 0.0
qs["q"] = np.arange(len(qs))
# events at time < T count; a query at time t sits after events with t' < t: sort events before queries on ties is wrong,
# so shift queries by -0.5 s to come before same-second closes.
import os
if os.environ.get("STALE"): qs["t"] = (qs.t // 86400) * 86400 - 0.5
else: qs["t"] = qs.t - 0.5
allr = pd.concat([ev, qs], ignore_index=True).sort_values(["w", "t"], kind="mergesort")
isev = (allr.q < 0).astype(np.int64)
allr["n"] = isev.groupby(allr.w).cumsum()
allr["sr"] = allr.r.groupby(allr.w).cumsum()
allr["sw"] = allr.win.astype(np.int64).groupby(allr.w).cumsum()
allr["sp"] = allr.pnl.groupby(allr.w).cumsum()
allr["sr2"] = (allr.r ** 2).groupby(allr.w).cumsum()
print("cum", resource.getrusage(resource.RUSAGE_SELF).ru_maxrss>>20, "MB", flush=True)
q = allr[allr.q >= 0].sort_values("q").reset_index(drop=True)
early = early.reset_index(drop=True)
early["n"] = q.n.values
early["mr"] = np.where(q.n > 0, q.sr / q.n.clip(lower=1), np.nan)
early["wr"] = np.where(q.n > 0, q.sw / q.n.clip(lower=1), np.nan)
early["pnl"] = q.sp.values
var = q.sr2 / q.n.clip(lower=1) - (q.sr / q.n.clip(lower=1)) ** 2
early["t"] = np.where(q.n.values >= 5, early.mr.values / np.sqrt(var.clip(lower=1e-6).values / q.n.clip(lower=1).values), np.nan)

def tag(e):
    e["smart"] = ((e.n >= 10) & (e.t > 1.645) & (e.mr > 0.1)).astype(int)
    e["rich"] = ((e.n >= 10) & (e.pnl > 20)).astype(int)
    e["loser"] = ((e.n >= 10) & (e.wr < 0.25)).astype(int)
    e["fresh"] = (e.n == 0).astype(int)
    e["exp"] = (e.n >= 10).astype(int)
    return e

early = tag(early)
early["smart_sol"] = early.i * early.smart
g = early.groupby("L")
feat = pd.DataFrame({
    "sw_smart": g.smart.sum(), "sw_rich": g.rich.sum(), "sw_loser": g.loser.sum(), "sw_fresh": g.fresh.sum(),
    "sw_exp": g.exp.sum(), "sw_n": g.size(), "sw_smart_sol": g.smart_sol.sum(), "sw_best_pnl": g.pnl.max(),
    "sw_mean_wr": g.wr.mean(), "sw_mean_mr": g.mr.mean(),
}).reindex(np.arange(len(d))).fillna({"sw_smart": 0, "sw_rich": 0, "sw_loser": 0, "sw_fresh": 0, "sw_exp": 0, "sw_n": 0, "sw_smart_sol": 0})
feat["sw_loser_share"] = feat.sw_loser / feat.sw_exp.clip(lower=1)
feat.to_csv(f"{D}/sw/smart-feats{os.environ.get('STALE','')}.csv", index=False)
d[["mint", "createdAt", "y2", "y3", "cap5", "x_after5"]].join(feat).to_csv(f"{D}/sw/smart-ds{os.environ.get('STALE','')}.csv", index=False)

# --- read
alive = d.cap5 >= 40
print("\nlaunches", len(d), "alive at 5 (cap5>=40 SOL)", int(alive.sum()))
for k in feat.columns:
    x = feat[k].fillna(-1)
    for name, m in (("all", slice(None)), ("alive", alive)):
        y = d.y2[m]
        if y.nunique() > 1:
            print(f"  AUC {k:16s} {name:5s} {roc_auc_score(y, x[m]):.3f}")
print("\n2x after min 5 by smart early buyers (alive at 5):")
dd = d[alive].join(feat)
for lo, hi in ((0, 0), (1, 1), (2, 3), (4, 999)):
    m = (dd.sw_smart >= lo) & (dd.sw_smart <= hi)
    print(f"  smart {lo}-{hi}: n {m.sum():6d}  2x {dd.y2[m].mean():.3f}  3x {dd.y3[m].mean():.3f}")
print("by losers share (exp>=3):")
for lo, hi in ((0, 0.2), (0.2, 0.4), (0.4, 0.6), (0.6, 1.01)):
    m = (dd.sw_exp >= 3) & (dd.sw_loser_share >= lo) & (dd.sw_loser_share < hi)
    print(f"  {lo}-{hi}: n {m.sum():6d}  2x {dd.y2[m].mean():.3f}")
