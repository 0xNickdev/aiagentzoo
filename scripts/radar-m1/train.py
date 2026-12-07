"""
ONE-TIME training of the frozen minute-1 model. Kept for the record; do not rerun to "update" the model.
Recipe = the 7 Dec 2026 study, checkpoint 1: HistGradientBoosting on minute-1 marks + candle shape,
label = minute-1 Lab trade after costs > 0, threshold = top 1% of the training scores.

usage: python train.py LAB_DB MARKS_FILE [--until 2026-12-07T00:00:00Z]
"""
import argparse, datetime as dt, hashlib, json, os, platform, sys
import numpy as np, sklearn, joblib
from sklearn.ensemble import HistGradientBoostingClassifier
import common as C

HERE = os.path.dirname(os.path.abspath(__file__))
PARAMS = dict(max_iter=300, learning_rate=0.05, max_leaf_nodes=15, min_samples_leaf=80, l2_regularization=1.0, random_state=0)
TOP = 0.01

ap = argparse.ArgumentParser()
ap.add_argument("lab_db"); ap.add_argument("marks")
ap.add_argument("--until", default="2026-12-07T00:00:00Z")
a = ap.parse_args()
until = int(dt.datetime.fromisoformat(a.until.replace("Z", "+00:00")).timestamp() * 1000)

lab = C.Lab(a.lab_db)
marks = C.load_marks(a.marks, lab)
X, y, T, M = C.dataset(lab, marks, t_to_ms=until)
keep = ~np.all(np.isnan(X), axis=0)  # as in the study: drop columns with no value at all in training
lab_y = (y > 0).astype(int)
clf = HistGradientBoostingClassifier(**PARAMS).fit(X[:, keep], lab_y)
s = clf.predict_proba(X[:, keep])[:, 1]
thr = float(np.quantile(s, 1 - TOP))

model_path = os.path.join(HERE, "model.joblib")
joblib.dump({"clf": clf, "keep": keep.tolist(), "features": C.FEATURES}, model_path)
sha = hashlib.sha256(open(model_path, "rb").read()).hexdigest()
iso = lambda ms: dt.datetime.fromtimestamp(ms / 1000, dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
pick = s >= thr
meta = {
    "model_file": "model.joblib", "model_sha256": sha,
    "trained_at_utc": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    "recipe": "7 Dec 2026 study, checkpoint 1 (research.py ITEM4 m=1, features base+new+candles)",
    "estimator": "sklearn.ensemble.HistGradientBoostingClassifier", "params": PARAMS,
    "label": "minute-1 Lab trade net return after costs > 0",
    "threshold": thr, "threshold_rule": f"np.quantile(train scores, {1 - TOP}) - top {TOP*100:.0f}% of training launches",
    "train_window_requested": {"from": None, "until_exclusive": a.until},
    "train_window_actual": {"first_launch": iso(int(T.min())), "last_launch": iso(int(T.max()))},
    "lab_db_last_read_launch": iso(lab.max_created()),
    "n_rows": int(len(y)), "n_positive": int(lab_y.sum()),
    "train_in_sample_top1pct": {"n": int(pick.sum()), "mean": float(y[pick].mean()), "win": float((y[pick] > 0).mean())},
    "versions": {"python": platform.python_version(), "sklearn": sklearn.__version__, "numpy": np.__version__, "joblib": joblib.__version__},
}
json.dump(meta, open(os.path.join(HERE, "model.json"), "w"), indent=2)
print(json.dumps(meta, indent=2))
print("kept columns:", [f for f, k in zip(C.FEATURES, keep) if k])
print("dropped columns:", [f for f, k in zip(C.FEATURES, keep) if not k])
