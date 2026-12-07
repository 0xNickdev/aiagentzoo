"""
Shared code for the frozen minute-1 radar model. Ported line for line from the 7 Dec 2026 study
(~/Desktop/radar-research-2026-12-07/research.py, checkpoint 1: features "base" + "new" + "candles", no odds,
no acceleration). Do not change feature code: the frozen model only means something with exactly these inputs.

Inputs:
  lab.db       - a copy of the node's Lab database (tables lab_coins, lab_candles), made with VACUUM INTO.
  marks file   - either the raw node file chain-marks.jsonl (fields mint, min, createdAt, verdict, ...)
                 or the study's extract marks.jsonl.gz (fields m, n, c, v, ...). Plain or gzipped.
"""
import gzip, json, sqlite3
from collections import defaultdict
import numpy as np

CHECKPOINT = 1  # minutes after launch

# Lab DEFAULT_STRATEGY, same as apps/node/src/chain/lab-api.ts backtest and research.py.
S = dict(tp=[(1.5, .5), (2, .5)], stop=.4, hold=360, size=.5, fee=1, trail=.15)
MIN_CAP_SOL = 30

BASE = ["buyers", "buys", "sells", "curveSol", "graduated", "creatorSoldPct", "bundlers", "bundlersHeldPct", "bundlersPeakPct",
        "bundledSol", "solIn", "solOut", "top5BuyingPct", "earlyHeldPct", "churnPct", "creatorFeesSol", "score"]
VERD = {"pass": 0, "caution": 1, "avoid": 2}
NEW = ["sol_per_buyer", "sol_per_trade", "avg_buy", "max_buy_share", "buyers_per_trade", "net_flow", "tiny_share", "max_buy"]
CAND = ["log_cap_sol", "r1", "r3", "r5", "dd_hi"]
FEATURES = BASE + ["verdict"] + NEW + CAND  # 31 columns, in model order before the keep mask


class Lab:
    """lab_coins with status='read' and their CoinGecko minute candles."""

    def __init__(self, path):
        self.db = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
        self.coins = {m: (c, json.loads(p), su) for m, c, p, su in
                      self.db.execute("SELECT mint, created_at, p, sol_usd FROM lab_coins WHERE status='read'")}
        self.symbol = {m: s for m, s in self.db.execute("SELECT mint, symbol FROM lab_coins WHERE status='read'")}
        self.cand = defaultdict(list)
        for m, t, o, h, l, c in self.db.execute("SELECT mint, t, o, h, l, c FROM lab_candles ORDER BY mint, t"):
            self.cand[m].append((t, o, h, l, c))

    def max_created(self):
        return max(c for c, _, _ in self.coins.values())


def load_marks(path, lab, minute=CHECKPOINT):
    """mint -> mark taken at `minute` after launch. Only marks with n == minute are kept (point in time).
    As in the study, if a mint has several marks for that minute the last line wins."""
    op = gzip.open if path.endswith(".gz") else open
    out = {}
    with op(path, "rt") as fh:
        for l in fh:
            try: j = json.loads(l)
            except Exception: continue
            if "m" not in j and "mint" in j:  # raw chain-marks.jsonl -> study field names
                j = dict(j, m=j["mint"], n=j.get("min"), c=j.get("createdAt"), v=j.get("verdict"))
            if j.get("n") != minute:  # POINT IN TIME: only the minute-1 mark, never a later one
                continue
            if j["m"] in lab.coins: out[j["m"]] = j
    return out


def fill_below(level, o, c):
    if o <= level: return o
    if c < level: return c
    return level


def trade(lab, mint, entry_min):
    """Net return of one Lab trade entering at entry_min (minutes, may be fractional), or None when there is
    nothing to buy. Entry = close of the first candle at or after the entry time. Same as research.py trade()."""
    if mint not in lab.coins: return None
    created, _, sol_usd = lab.coins[mint]
    cs = lab.cand.get(mint)
    if not cs: return None
    born = created // 1000
    i0 = next((i for i, x in enumerate(cs) if x[0] >= born + entry_min * 60), -1)
    if i0 < 0: return None
    e = cs[i0]; entry = e[4]
    cap_sol = entry / sol_usd
    if cap_sol < MIN_CAP_SOL: return None
    slip = S["size"] / max(1, (cap_sol * 32.19) ** .5)
    left, got, high, last = 1.0, 0.0, entry, entry
    steps = [list(x) for x in S["tp"]]
    for t, o, h, l, c in cs[i0 + 1:]:
        held = (t - e[0]) / 60
        if l <= entry * (1 - S["stop"]):
            got += left * fill_below(entry * (1 - S["stop"]), o, c) / entry; left = 0; break
        for st in steps:
            if left > 0 and h >= entry * st[0] and st[1] > 0:
                part = min(left, st[1]); got += part * st[0]; left -= part; st[1] = 0
        if S["trail"] and left > 0 and high > entry:
            lv = high * (1 - S["trail"])
            if lv > entry * (1 - S["stop"]) and l <= lv:
                got += left * fill_below(lv, o, c) / entry; left = 0; break
        high = max(high, h); last = c
        if held >= S["hold"]: break
    if left > 0: got += left * last / entry
    f = S["fee"] / 100
    net = got * (1 - slip) * (1 - f) / (1 + slip) * (1 - f)
    return net - 1


def num(x):
    if x is None: return np.nan
    return float(x)


def base_row(j):
    return [num(j.get(k)) for k in BASE] + [VERD.get(j.get("v"), np.nan)]


def new_row(j):
    b, bu, se, si, so = (num(j.get(k)) for k in ("buyers", "buys", "sells", "solIn", "solOut"))
    tr = (bu or 0) + (se or 0)
    mx, tiny = num(j.get("maxBuySol")), num(j.get("tinyBuyShare"))
    d = lambda a, c: a / c if c and c == c and c > 0 and a == a else np.nan
    return [d(si, b), d((si or 0) + (so or 0), tr), d(si, bu), d(mx, si), d(b, tr), d((si or 0) - (so or 0), si), tiny, mx]


def candle_row(lab, mint, m=CHECKPOINT):
    """Price shape from CoinGecko candles that OPENED before launch + m minutes."""
    created, p, su = lab.coins[mint]
    born = created // 1000
    cs = [x for x in lab.cand.get(mint, []) if x[0] < born + m * 60]  # POINT IN TIME: candles opened before minute 1
    if not cs: return [np.nan] * 5
    c = cs[-1][4]
    back = lambda k: next((x[4] for x in reversed(cs) if x[0] <= cs[-1][0] - k * 60), np.nan)
    hi = max(x[2] for x in cs)
    return [np.log(max(c / su, 1e-6)), c / back(1) - 1, c / back(3) - 1, c / back(5) - 1, c / hi - 1]


def feature_row(lab, mint, mark):
    return base_row(mark) + new_row(mark) + candle_row(lab, mint, CHECKPOINT)


def dataset(lab, marks, t_from_ms=None, t_to_ms=None, need_trade=True):
    """Rows for launches with a minute-1 mark. With need_trade (training, as in the study) a row is kept only when
    the minute-1 Lab trade exists (entry candle present, cap >= 30 SOL); y is that trade's net return."""
    X, y, T, M = [], [], [], []
    for mint, j in marks.items():
        created = lab.coins[mint][0]
        if t_from_ms is not None and created < t_from_ms: continue
        if t_to_ms is not None and created >= t_to_ms: continue
        r = trade(lab, mint, CHECKPOINT) if need_trade else None
        if need_trade and r is None: continue
        X.append(feature_row(lab, mint, j)); y.append(np.nan if r is None else r); T.append(created); M.append(mint)
    return np.array(X, float).reshape(-1, len(FEATURES)), np.array(y, float), np.array(T), np.array(M)
