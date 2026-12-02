"""
Radar v3 features from our own stream: the minute 1/2/3/5 marks (chain-marks.jsonl) and what history.db says the
coin did after. One row per pump.fun launch with a minute-five mark.

Target: the cap after minute five reached 2x / 3x the minute-five cap (cap_peak after minute five over the curve cap
at minute five). A peak before minute five does not count (conservative: such coins count as not reaching).
"""
import numpy as np
import pandas as pd


def curve_cap(curve):
    return (30 + curve.fillna(0).clip(lower=0)) ** 2 / 32.19


DEV = ["dev_prior", "dev_prior_grad", "dev_grad_rate", "dev_prior_maxpeak", "dev_prior_medpeak", "dev_prior_dumped", "dev_prior_24h", "dev_last_gap_min"]


def build(path, dev_path=None):
    d = pd.read_csv(path)
    if dev_path:
        d = d.merge(pd.read_csv(dev_path), on="mint", how="left")
    d = d[d.venue.isna() | (d.venue == "")].copy()  # pump.fun only
    d["t5"] = d.createdAt + 5 * 60_000
    d["cap5"] = curve_cap(d.m5_curveSol)
    d.loc[d.m5_graduated == 1, "cap5"] = np.nan  # graduated by minute five: the curve cap no longer says the cap
    after5 = d.cap_peak_at > d.t5
    d["x_after5"] = np.where(after5, d.cap_peak / d.cap5, 1.0)
    d["y2"] = (d.x_after5 >= 2).astype(int)
    d["y3"] = (d.x_after5 >= 3).astype(int)
    d["y5"] = (d.x_after5 >= 5).astype(int)
    f = pd.DataFrame(index=d.index)
    for m in (1, 2, 3, 5):
        p = f"m{m}_"
        f[p + "buyers"] = d[p + "buyers"]
        f[p + "net"] = d[p + "solIn"] - d[p + "solOut"]
        f[p + "vol"] = d[p + "solIn"] + d[p + "solOut"]
        f[p + "curve"] = d[p + "curveSol"]
    for k in ["buys", "sells", "creatorSoldPct", "bundlers", "bundlersHeldPct", "bundlersPeakPct", "bundledSol", "top5BuyingPct", "earlyHeldPct", "churnPct", "creatorFeesSol", "maxBuySol", "tinyBuyShare", "score", "verdict", "calls"]:
        f["m5_" + k] = d["m5_" + k]
    # acceleration and shape
    f["buyers_5_over_1"] = d.m5_buyers / d.m1_buyers.clip(lower=1)
    f["buyers_5_minus_3"] = d.m5_buyers - d.m3_buyers
    f["net_5_minus_3"] = f.m5_net - f.m3_net
    f["curve_5_minus_3"] = d.m5_curveSol - d.m3_curveSol
    f["sol_per_buyer"] = d.m5_solIn / d.m5_buyers.clip(lower=1)
    f["sell_ratio"] = d.m5_sells / (d.m5_buys + d.m5_sells).clip(lower=1)
    f["maxbuy_share"] = d.m5_maxBuySol / d.m5_solIn.clip(lower=0.01)
    f["log_cap5"] = np.log(d.cap5)
    f["hour"] = (d.createdAt // 3_600_000) % 24
    if dev_path:
        for k in DEV:
            f[k] = d[k]
        f["dev_dump_rate"] = d.dev_prior_dumped / d.dev_prior.clip(lower=1)
    d["day"] = pd.to_datetime(d.createdAt, unit="ms").dt.date
    keep = d.cap5.notna()
    return d[keep], f[keep]
