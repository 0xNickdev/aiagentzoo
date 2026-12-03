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
| 30 Nov - 2 Dec (Lab candles) | 34 | +18.2% | | 62% |
| 26 - 30 Nov (candles fetched for the test) | 179 | +9.3% | +2.2..+15.9 | 47% |
| same days, large crowd with few losers | 214 | -7.3% | -11.2..-4.6 | 28% |
| same days, random live launches | 195 | -7.1% | -9.4..-3.0 | 30% |

Thresholds were set before any trade was replayed. Shipped as `apps/node/src/chain/crowd.ts`.

Files: `smart.py` (features from a ledger export, paths point at a local scratch folder), `replay-picks.mjs`
(per-group, per-day replay with capped means and a bootstrap interval on a local lab.db copy).
