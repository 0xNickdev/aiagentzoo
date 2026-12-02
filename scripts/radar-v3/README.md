# Radar v3 research (2 Dec 2026): rejected

A gradient-boosted model on our own minute-five marks (191,580 pump.fun launches, 13-30 Nov) for "the cap after
minute five reaches 2x the minute-five cap", with real trades replayed on CoinGecko minute candles (buy at minute 6,
half at 1.5x and 2x, 15% trailing stop, 40% stop, 1% fee each way, slippage).

| Fold (fit before, trade on) | Top 20 a day, net per trade |
|---|---|
| fit to 25 Nov, 26 Nov - 1 Dec | +10.2% (95 trades) |
| fit to 20 Nov, 21-25 Nov | -5.6% (94 trades) |
| fit to 28 Nov, 30 Nov - 1 Dec | -10.3% (32 trades) |

Not stable across weeks, so it did not ship. Ranking is strong (AUC 0.93-0.95, mostly dead against alive) but the
picks do not trade profitably. Dev history (prior launches, migrations, best peak, known at launch time only) did not
improve it. A "buy near the curve floor" rule also lost (-7.8%).

Files: `features.py` (own-stream features), `baseline.py`, `compare.py`, `picks.py` (fold picks), `export.py` (trees
to JSON), `trade-check.mjs` / `trade-days.mjs` (replays; run them in a throwaway container, never inside the live
node: one run pushed north over its memory limit and restarted it), `local-replay.mjs` (replays on a local lab.db),
`rejected/` (the TypeScript evaluator, checked equal to the fit to 1e-6).
