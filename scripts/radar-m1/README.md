# radar-m1: frozen minute-1 model, forward test

The 7 Dec 2026 radar study (~/Desktop/radar-research-2026-12-07.md) found one model that held out of time:
gradient boosting on the minute-1 chain marks plus candle shape up to minute 1, top 1% of launches. This folder
freezes that model before any forward data exists, so the forward result cannot be fitted after the fact.

## What is frozen
- `model.joblib` - sklearn HistGradientBoostingClassifier (max_iter=300, learning_rate=0.05, max_leaf_nodes=15,
  min_samples_leaf=80, l2_regularization=1.0, random_state=0) plus the column keep mask.
- sha256: `292385045f9569ab06cb46b9770d2a0d185185dc7ca41c0d8f70cfd57871fb34`
- threshold: `0.5843710880116596` (99th percentile of the training scores = top 1%).
- Frozen 7 Dec 2026, about 13:53 UTC. Training is deterministic: a second run gave a byte-identical file.
- Train rows: 19,109 launches (2,764 with a profitable minute-1 trade). Training launches: 30 Nov 2026 14:14 UTC
  to 6 Dec 2026 13:04 UTC. The cut was "launches before 7 Dec 00:00 UTC", but the Lab reads a coin about a day
  after launch, so the snapshot (VPS ~/research/radar-1207, taken 7 Dec 13:16 UTC) had nothing later than
  6 Dec 13:04. Launches from 6 Dec 13:04 to 8 Dec 00:00 are in neither training nor the forward test.
- Versions: Python 3.13.12, scikit-learn 1.9.1, numpy 2.5.5, joblib 1.6.0. Load the model with the same
  scikit-learn version.
- `model.json` - all of the above in machine form. `features.json` - ordered feature list, keep mask, how each
  feature is computed and the point-in-time rules.

## Rule
**The model file and the threshold must not change.** score.py refuses to run when the sha256 of model.joblib
differs from model.json. Do not rerun train.py to "refresh" the model during the forward test. If the model
is ever retrained, that is a new model and needs its own forward test.

## Forward window
- Launches from **8 Dec 2026 00:00 UTC** onward.
- Grade after 5-7 days of launches, on a lab.db snapshot taken at least a day after the last launch in the
  window (the Lab reads coins about a day late, and every trade needs its 360-minute hold).
- What counts: trades after costs with entry 30 s and 60 s late, not only the minute-1 candle. Series and
  non-series picks reported apart. In the study 97 of 106 walk-forward picks were relaunch series.

## Point in time
Features use only the minute-1 mark and candles that opened before launch + 60 s:
- common.py `load_marks`: `if j.get("n") != minute: continue` - only the minute-1 mark.
- common.py `candle_row`: `if x[0] < born + m * 60` - only candles opened before minute 1.
- score.py: `C.dataset(..., need_trade=False)` - no trade outcome is read when scoring.

A candle opened before launch + 60 s can close up to launch + 120 s, so the candle features may see about one
minute more price than the mark. It is the study's recipe and it always ends before the entry candle closes.

## Files
- `common.py` - feature code and Lab trade rules, ported from the study's research.py.
- `train.py` - the one-time training, kept for the record.
- `score.py` - scores launches in a date range and lists the picks.
- `grade.py` - grades the picks: entry at the minute-1 candle, +30 s and +60 s (first candle at or after
  launch + 90 s / + 120 s), Lab DEFAULT_STRATEGY (take profit half at 1.5x and half at 2x, stop -40%, 15% trail,
  360 min hold, 0.5 SOL, 1% fee per fill, constant-product slippage, no entry under a 30 SOL cap). Series =
  ticker launched 5+ times among the Lab's read coins.

## How to run
Make the data with a throwaway container, never docker exec inside zoo-north, zoo-canyon or zoo-marsh. For
example on the VPS:

```
mkdir -p ~/research/m1-fwd
docker run --rm -v /home/ubuntu/zoo-data/north:/data:ro -v ~/research/m1-fwd:/out zooai-node:latest \
  node -e "const {DatabaseSync}=require('node:sqlite');new DatabaseSync('/data/lab.db',{readOnly:true}).exec(\"VACUUM INTO '/out/lab.db'\")"
cp /home/ubuntu/zoo-data/north/chain-marks.jsonl ~/research/m1-fwd/   # or the gzipped extract from ex.js
```

Then locally, in a Python with scikit-learn 1.9.1:

```
python score.py lab.db chain-marks.jsonl --from 2026-12-08T00:00:00Z --to 2026-12-15T00:00:00Z --out picks.json
python grade.py lab.db picks.json
```

## Smoke test (in sample, so it looks good on purpose)
Scored on 6 Dec 2026, the last training day (launches read up to 13:04 UTC): 4,697 launches scored, 23 picks.
- every scored launch at minute 1: n=1,353, -13.7%, win 16%
- all picks: minute 1 n=19 +33.6% win 79%; +30 s +30.5%; +60 s +14.1%
- series: 21 picks, minute 1 +35.5%; non-series: 2 picks, +17.3%
- whole training set, top 1%: n=192, +30.6%, win 78%

These are training launches. The study's out-of-time result for the same recipe was +11.7% (top 1%, half
split) and +6.3% (day walk-forward), and that is the range to compare the forward test with.
