# Crowd signal research (3 Dec 2026): shipped

Question: do the first buyers' own records predict a runner? Data: our wallet ledger (history.db `wallet_pnl`, 9.3M
wallet-coin rows, full coverage from 26 Nov), minute-five marks and outcomes from our stream, trades replayed on
CoinGecko minute candles.

- Early buys by wallets with a profitable record: no signal (AUC ~0.5). Not copy trading.
- Early buyers who are seasoned (10+ coins sold) but usually lose (under 25% of sold coins above cost): when they are
  60%+ of the seasoned early buyers of a live launch (curve cap 40+ SOL at minute five), 43-48% doubled after minute
  five against 16-20%, inside the same crowd size and in both halves of the week, also with wallet records a day old.
- Trades (buy at minute six, Lab default exits, 1% fee each way, slippage):

| Window | Trades | Net per trade | 90% interval | Won |
|---|---|---|---|---|
| 30 Nov - 2 Dec (Lab candles), honest stop fills, bought the minute it fires | 33 | +14.0% | -2.6..+29.6 | 61% |
| same, a minute later (entry 6) | 31 | +11.7% | | 55% |
| same window, every launch traded the same way | 4,085 | -12.1% | | 14% |

Until 3 Dec the replay booked a stop at the stop price; a pump.fun dump often jumps past it inside one candle, so stops
now fill at the open on a gap or the close when the candle dumps through (`fillBelow` in lab-api.ts). The first test
(26 - 30 Nov: 179 trades, +9.3% net, 90% interval +2.2..+15.9; large crowd with few losers -7.3%; random live -7.1%)
used the old fills and its candles were not kept, so it is shown here only as history.

Thresholds were set before any trade was replayed. Shipped as `apps/node/src/chain/crowd.ts`.

Files: `smart.py` (features from a ledger export, paths point at a local scratch folder), `replay-picks.mjs`
(per-group, per-day replay with capped means and a bootstrap interval on a local lab.db copy).


3 Dec sweep (first half of the Lab window to choose, second half to check): odds bands, volume, money flow, verdict,
momentum entries at 10-30 min, the shape of the first five candles and 336 exit rules. Only the crowd signal stayed
positive in both halves (+14.9% / +12.2%); exit rules tuned on the first half failed on the second, so none shipped.

## Forward record and why it failed (5 Dec)

The thresholds stayed frozen; the forward record is every launch from 3 Dec on, traded the same way (Lab, bought the
minute it fires, default exits, after costs):

| Window | Trades | Net per trade | 90% interval | Won |
|---|---|---|---|---|
| 30 Nov - 2 Dec (chosen on) | 33 | +14.0% | -2.7..+30.9 | 61% |
| 3 - 4 Dec (forward, 4 Dec graded to ~06:00 UTC) | 29 | -24.3% | -39.0..-7.2 | 31% |
| live coins at minute five that did not fire, 3 - 4 Dec | 643 | -18.9% | | 22% |

Why (`farm-check.cjs` on the wallet ledger, run in a throwaway container): every firing but one was a relaunch of a
ticker seen in the 24 hours before (FIGHT x10, PQC Panic x11, Tesla Throne x7, MrBeast, Anthropic, Gemini...). 392
wallets were early buyers in five or more firings; in most firings they were 85-98% of the early buyers, against 6.6%
in launches that did not fire, and 62-69% of a firing's early buyers had bought a firing in the 24 hours before
(launches that did not fire: 11-36%). The "seasoned retail who usually lose" are mostly a farm's volume wallets that
buy every relaunch of a series and lose by design; the 30 Nov - 2 Dec profit was that series while it pumped. Rules
tried after seeing 3-4 Dec (first launch of a series only: 9 trades +22% then 7 trades -21%; a cap band; under 90%
seasoned) do not rescue it and would be post hoc anyway. It stays on the record as a label, not a buy signal.
