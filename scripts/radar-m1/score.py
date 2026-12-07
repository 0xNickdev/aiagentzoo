"""
Score launches in a date range with the FROZEN minute-1 model and list the picks (score >= frozen threshold).
Features use only what is known at minute 1: the minute-1 chain mark and candles opened before launch + 60 s
(see common.load_marks and common.candle_row). No trade outcome is read here.

usage: python score.py LAB_DB MARKS_FILE --from 2026-12-08T00:00:00Z --to 2026-12-15T00:00:00Z [--out picks.json]
"""
import argparse, datetime as dt, hashlib, json, os, sys
import numpy as np, joblib
import common as C

HERE = os.path.dirname(os.path.abspath(__file__))
ms = lambda s: int(dt.datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp() * 1000)
iso = lambda v: dt.datetime.fromtimestamp(v / 1000, dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

ap = argparse.ArgumentParser()
ap.add_argument("lab_db"); ap.add_argument("marks")
ap.add_argument("--from", dest="frm", required=True); ap.add_argument("--to", required=True)
ap.add_argument("--out")
a = ap.parse_args()

meta = json.load(open(os.path.join(HERE, "model.json")))
path = os.path.join(HERE, meta["model_file"])
sha = hashlib.sha256(open(path, "rb").read()).hexdigest()
if sha != meta["model_sha256"]:
    sys.exit(f"model file changed: sha256 {sha} != frozen {meta['model_sha256']}")
art = joblib.load(path)
assert art["features"] == C.FEATURES, "feature list differs from the frozen one"
clf, keep, thr = art["clf"], np.array(art["keep"]), meta["threshold"]

lab = C.Lab(a.lab_db)
marks = C.load_marks(a.marks, lab)  # minute-1 marks only
X, _, T, M = C.dataset(lab, marks, ms(a.frm), ms(a.to), need_trade=False)  # no outcome used
s = clf.predict_proba(X[:, keep])[:, 1] if len(M) else np.array([])
order = np.argsort(-s)
picks = [{"mint": M[i], "symbol": lab.symbol.get(M[i]), "launched": iso(int(T[i])), "score": round(float(s[i]), 4)}
         for i in order if s[i] >= thr]

print(f"model sha256 {sha} (ok), threshold {thr:.4f}")
print(f"window {a.frm} .. {a.to}: {len(M)} launches with a minute-1 mark scored, {len(picks)} picks "
      f"({100 * len(picks) / max(1, len(M)):.2f}%); Lab has read launches up to {iso(lab.max_created())}")
for p in picks:
    print(f"  {p['launched']}  {p['score']:.3f}  {str(p['symbol'])[:14]:14s} {p['mint']}")
if a.out:
    json.dump({"model_sha256": sha, "threshold": thr, "from": a.frm, "to": a.to, "n_scored": len(M),
               "scored_mints": M.tolist(), "picks": picks}, open(a.out, "w"))
