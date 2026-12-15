<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/logo-dark.svg" />
  <img src=".github/assets/logo-light.svg" alt="ZOOAI" width="300" />
</picture>

# ZOOAI AGENCY

**See who you are buying from. Live on-chain x-ray for Solana launches.**

[![Winner](.github/badges/winner.svg)](#recognition)
[![Encode x Solana](.github/badges/encode-x-solana.svg)](#recognition)
[![Website](.github/badges/website.svg)](https://zooaiagency.com)
[![X](.github/badges/x.svg)](https://x.com/zooclawagency)
[![Telegram bot](.github/badges/telegram-bot.svg)](https://t.me/zooaiagency_bot)
[![Chrome extension](.github/badges/chrome-extension.svg)](https://chromewebstore.google.com/detail/zooai-x-ray/jbkieaokkiiajaeclogolieicogbkndl)
[![License: MIT](.github/badges/license-mit.svg)](LICENSE)
[![$ZOOAGENCY](.github/badges/zooagency.svg)](https://solscan.io/token/2dZn4npTgAexBYquT3UqQXGiBdZf4F9tDTw419jEoS6B)
[![CI](https://github.com/0xNickdev/aiagentzoo/actions/workflows/ci.yml/badge.svg)](https://github.com/0xNickdev/aiagentzoo/actions/workflows/ci.yml)

[**X-Ray**](https://zooaiagency.com/xray) · [**Live feed**](https://zooaiagency.com/feed) · [**Runner radar**](https://zooaiagency.com/radar) · [**Odds Lab**](https://zooaiagency.com/lab) · [**Chrome extension**](https://chromewebstore.google.com/detail/zooai-x-ray/jbkieaokkiiajaeclogolieicogbkndl) · [**Telegram bot**](https://t.me/zooaiagency_bot) · [**API for agents**](https://zooaiagency.com/skill.md) · [**Roadmap**](https://zooaiagency.com/roadmap) · [**$ZOOAGENCY**](https://zooaiagency.com/token)

</div>

## ZOO Odds Lab: memecoin odds you can check

**New since 1 Dec 2026, built for the CoinGecko Long Tail hackathon (Trading & Financial Markets track).** Live at [zooaiagency.com/lab](https://zooaiagency.com/lab). Demo video (2:27): [youtu.be/FL5wPxlETVU](https://youtu.be/FL5wPxlETVU). Market data provided by [CoinGecko](https://www.coingecko.com/en/api).

Anyone can post a memecoin call. The Lab is how you check ours. At minute five the X-Ray puts odds on every pump.fun launch passing four market caps (about $6K, $22K, $51K and $102K). A day later the Lab grades every one of those odds on **CoinGecko's onchain minute candles, not on our own stream**, so a gap or bug in our data cannot flatter our record. Then it replays trading rules on the same candles, with fees, slippage and stops that fill where the candle really went.

<p align="center"><img src=".github/assets/lab-finding.png" alt="The Odds Lab: every graded launch drawn as one square ordered by our odds, lit when it passed the line" width="900" /></p>

**As of 15 Dec the Lab has graded 178,891 launches on CoinGecko candles; the live calibration is at [`/v1/lab/calibration`](https://north.zooaiagency.com/v1/lab/calibration).**

**What the record says (30 Nov - 4 Dec, 52,030 launches graded, re-pull any figure from [`/v1/lab/screen`](https://north.zooaiagency.com/v1/lab/screen)):**

| Rule, bought at minute five, after a 1% fee each way and slippage | Trades | Mean per trade | Won |
|---|---:|---:|---:|
| Crowd signal (who the first buyers are by their own record) | 63 | -3.0% | 48% |
| Odds screen (our odds 5%+, 100 SOL traded, no serial dumpers or ticker copies) | 381 | -15.5% | 25% |
| Every launch | 7,555 | -12.7% | 16% |

- **The crowd signal held for three days, then lost, and the Lab caught it.** At minute five, three or more of a coin's early buyers (0.1 SOL+) are wallets that have sold 10+ coins in our ledger and usually lose. Chosen on 30 Nov - 2 Dec: 33 trades, +14.0%, 61% won. Then, with its thresholds frozen, 3-4 Dec: 30 trades, -21.8% (3 Dec 22 trades -12.6%, 4 Dec 8 trades -47%). Why: 61 of its 62 firings were relaunches of a ticker seen in the day before (FIGHT, PQC Panic, Tesla Throne), and 392 wallets were early buyers in five or more firings, 85-98% of the early buyers there against 6.6% elsewhere. The "retail that usually loses" was mostly one farm's volume wallets buying every relaunch of its series. Every fix we tried was chosen after seeing those days and failed on them, so none shipped; the crowd is now shown as a label, not a reason to buy ([`scripts/crowd`](scripts/crowd)). This is what the Lab is for: a rule that looked right on its first days, graded on candles we do not control, until it stopped being right.
- **Ranking is not a trade, and the Lab shows both.** Launches our odds put in the top 5% passed $22K 20 times as often as the rest (15.5% against 0.76% on 30 Nov - 2 Dec; AUC 0.78 on all 52,030, 0.75 among only the launches with 10+ buyers by minute five). The trades on them still lose after costs: from minute five most fall back before the target. A 3 Dec sweep of odds bands, volume, entry minutes 10-30, candle shapes and 336 exit rules found nothing else that held on the second half of the record, so none of it shipped ([`scripts/crowd`](scripts/crowd)).
- **Stops fill where the candle went.** A stop sells at the candle's open on a gap, at its close when one candle dumps through, and at the stop only on a wick ([`fillBelow`](apps/node/src/chain/lab-api.ts)). A holder caught that the old fill at the stop's own price turned a -10% stop into +57.8%; the honest figure is +9.7%, and every number on the page and here was re-run.
- **Every trade on the record.** Each result comes with every trade by how it ended (a histogram from -100% to +200%), the result of each launch day on its own, the full trade list and a CSV, and a rule pinned to compare against. Settings live in the address, so a link is the exact rule.
- **Each launch at its own SOL price.** The lines are in SOL, the candles in dollars: each launch is converted at SOL's price at its own minute five, read from the SOL/USDC pool's CoinGecko candles, not at the price on the day it was graded.
- **Dead coins count.** A coin CoinGecko has no pool for is kept and counted as a failure, never dropped. Launches with fewer than ten buyers at minute five are sampled one in ten and weigh ten, so the totals stand for every launch.
- **Where it was wrong.** The coins the odds liked most that never passed and the ones they doubted most that passed anyway, copies of one ticker grouped with their count ($INFINITE was launched 130 times).

<p align="center"><img src=".github/assets/lab-screener.png" alt="The screener: the crowd signal or the odds screen, and its trades after costs with every trade drawn by result" width="900" /></p>

<p align="center"><img src=".github/assets/lab-field.gif" alt="The field re-sorting as the market cap line changes" width="720" />&nbsp;<img src=".github/assets/lab-calibration.png" alt="Reliability chart: what our odds said against how many passed on CoinGecko candles" width="420" /></p>

### How the CoinGecko API is used

The collector ([`apps/node/src/chain/lab.ts`](apps/node/src/chain/lab.ts)) runs on our north node every ten minutes:

1. When a launch is 24 to 46 hours old, the odds it got at minute five (stored the moment they were made) are queued in `lab.db`.
2. `GET /onchain/networks/solana/tokens/{mint}/pools` finds the coin's pools (bonding curve and graduated pool) and their reserves. No pool: the coin is kept as `missing`.
3. `GET /onchain/networks/solana/pools/{pool}/ohlcv/minute?aggregate=1&limit=1000&before_timestamp=...` reads the first 24 hours of minute candles for up to three pools, paging back to the launch when a busy coin fills a page. Prices become market caps through the pool's FDV over price; where two pools traded in one minute the busier candle wins.
4. The peak after minute five decides each line; [`lab-api.ts`](apps/node/src/chain/lab-api.ts) serves calibration and backtests from those candles only.

Calls are paced at 240 a minute, under the Analyst plan's 500. The key (`COINGECKO_API_KEY`) lives only in the node's environment: the site calls our API, never CoinGecko directly.

### How Solana is used

- **The launches are Solana launches.** Our stream reads pump.fun, PumpSwap, Raydium LaunchLab, Meteora and Raydium; the odds, and so the Lab, cover pump.fun launches, because the odds models were fitted on pump.fun's bonding curve (other launchpads graduate differently and would need their own). Each launch's odds come from our own read of the Solana chain at minute five: a Yellowstone gRPC stream decodes every pump.fun and PumpSwap transaction ([`pump.ts`](apps/node/src/chain/pump.ts)), and the screener's minute-five facts (SOL traded, the dev's record, our verdict) come from the same stream.
- **The grading is Solana pool history.** CoinGecko's `solana` network: each coin's pump.fun bonding curve and its PumpSwap or Raydium pool after graduation, minute by minute.
- **From a screened coin to a trade.** Every coin on the page opens in the X-Ray, which swaps through Jupiter, signed in the user's own Solana wallet (Phantom, Solflare, Backpack, any Wallet Standard wallet); nothing is custodied.
- **For trading bots.** The same checks are a Model Context Protocol server at `https://north.zooaiagency.com/mcp`: `pre_trade_check` joins our verdict with CoinGecko's pool liquidity and the price impact of a buy, plus the lab's record and backtests ([`mcp.ts`](apps/node/src/routes/mcp.ts)).

### Built since 1 Dec 2026

| Commit | |
|---|---|
| [`9b00031`](https://github.com/0xNickdev/aiagentzoo/commit/9b00031) | the odds ladder: chance of passing ~$20K, $50K and $100K after minute five, three new models |
| [`15bf4d9`](https://github.com/0xNickdev/aiagentzoo/commit/15bf4d9) | every launch's minute-five odds kept for grading |
| [`86aff58`](https://github.com/0xNickdev/aiagentzoo/commit/86aff58) | the Lab collector and grader on CoinGecko onchain candles |
| [`e1e6d7b`](https://github.com/0xNickdev/aiagentzoo/commit/e1e6d7b) | paced reads under the API budget |
| [`9255c6e`](https://github.com/0xNickdev/aiagentzoo/commit/9255c6e) | second page of candles for busy coins, honest misses per line |
| [`04be40e`](https://github.com/0xNickdev/aiagentzoo/commit/04be40e) | the `/lab` page: calibration chart, misses, strategy replay |
| [`89cf080`](https://github.com/0xNickdev/aiagentzoo/commit/89cf080) | the field of every launch (`/v1/lab/field`) |
| [`8a5df13`](https://github.com/0xNickdev/aiagentzoo/commit/8a5df13) | the screener over minute-five facts, trades before and after costs (`/v1/lab/screen`) |
| [`eba9db9`](https://github.com/0xNickdev/aiagentzoo/commit/eba9db9) | `npm run lab:verify`: re-read a random sample with your own key (`/v1/lab/sample`) |
| [`1fd5f35`](https://github.com/0xNickdev/aiagentzoo/commit/1fd5f35) | the pre-trade MCP server for trading bots |
| [`f2ef593`](https://github.com/0xNickdev/aiagentzoo/commit/f2ef593) | odds recalibrated with minute-five volume, fitted on launches graded on CoinGecko candles |
| [`55cb7d3`](https://github.com/0xNickdev/aiagentzoo/commit/55cb7d3) | timeouts sell at the hold's close, an optional trailing stop |
| [`075dbce`](https://github.com/0xNickdev/aiagentzoo/commit/075dbce) | the crowd signal: who the first buyers are by their own record |
| [`6c075cf`](https://github.com/0xNickdev/aiagentzoo/commit/6c075cf) | stops fill where the candle went, not at the stop's price |
| [`3c4386e`](https://github.com/0xNickdev/aiagentzoo/commit/3c4386e) | every trade bucketed by result, worst and best before costs |
| [`ffdc880`](https://github.com/0xNickdev/aiagentzoo/commit/ffdc880) | the page redesigned: every miss on the record, the result after costs first |
| [`b9990d4`](https://github.com/0xNickdev/aiagentzoo/commit/b9990d4) | every trade as a list or CSV, a rule pinned to compare, the Lab in Chinese |
| [`e89e340`](https://github.com/0xNickdev/aiagentzoo/commit/e89e340) | each launch day's result on its own; the crowd preset buys the minute it fires |
| [`101e922`](https://github.com/0xNickdev/aiagentzoo/commit/101e922) | crowd signals pushed to holders in Telegram |
| [`b597139`](https://github.com/0xNickdev/aiagentzoo/commit/b597139) | each launch converted at SOL's price at its own minute five, from CoinGecko candles of the SOL/USDC pool |
| [`3cc028f`](https://github.com/0xNickdev/aiagentzoo/commit/3cc028f) | the harder AUC: among only launches with 10+ buyers by minute five |
| [`d93743b`](https://github.com/0xNickdev/aiagentzoo/commit/d93743b) | the odds volume layer refitted on 51,711 graded launches |
| [`b11db91`](https://github.com/0xNickdev/aiagentzoo/commit/b11db91) | odds from where the bonding curve stands at minutes 10-30, fitted and checked out of time on the Lab |
| [`ed1dc1f`](https://github.com/0xNickdev/aiagentzoo/commit/ed1dc1f) | the crowd signal's forward loss and the wallet farm behind it, on the page |

The X-Ray, the stream, the bot and everything below [Recognition](#recognition) existed before 1 Dec. The Lab reuses the X-Ray's odds and the stream, and adds the grading on CoinGecko candles, the backtests, the crowd signal and the page.

### Check our numbers with your own key (two minutes)

You do not need our node, our stream or any other key: only Node.js 22.18+ (it runs TypeScript and SQLite with no build step) and a CoinGecko API key (a free Demo key works with `--demo`).

```bash
git clone https://github.com/0xNickdev/aiagentzoo && cd aiagentzoo && npm install
COINGECKO_API_KEY=your-key npm run lab:verify -w @aiagentzoo/node -- --n 100
```

[`lab-verify.ts`](apps/node/scripts/lab-verify.ts) takes a random sample of graded launches from our public API (each one's odds at minute five, stored when they were made, and the peak we found), reads every one again from CoinGecko's onchain API with your key using the same collector, compares each peak with ours, then grades the odds and replays the default strategy on your copy of the candles. On 2 Dec: 40 of 40 peaks matched within 2%. If our numbers were made up, they would not match.

### Run the Lab

Follow [Run it locally](#run-it-locally) with `COINGECKO_API_KEY` set for the north node (a [CoinGecko API](https://www.coingecko.com/en/api) key with onchain access). The collector starts three minutes after boot and grades launches once they are a day old. Then:

```bash
curl localhost:8781/v1/lab/calibration
curl "localhost:8781/v1/lab/backtest?rung=1&minP=0.1&entry=5&tp=1.5:0.5,2:0.5&stop=0.4&hold=360&size=0.5&fee=1"
curl "localhost:8781/v1/lab/screen?rung=1&crowd=1&entry=5&tp=1.5:0.5,2:0.5&stop=0.4&hold=360&trail=0.15&size=0.5&fee=1"   # the crowd signal
```

or open `http://localhost:5173/lab`. The same endpoints are public on our node: [calibration](https://north.zooaiagency.com/v1/lab/calibration), [backtest](https://north.zooaiagency.com/v1/lab/backtest). Tests: `npm test -w @aiagentzoo/node` (`test/lab.test.ts`).

## Recognition

<p align="center"><img src="apps/web/public/hackathon-winner.png" alt="Winner certificate, Encode Club x Solana Hackathon 2026" width="720" /></p>

ZOOAI won **Best Consumer App on Solana** at the Encode Club x Solana Hackathon 2026 (12 October - 16 November 2026), one of the final 8.
The prize is a place in the **Encode Club x Solana accelerator**. The day after the final we cut everything that was not the x-ray: what was built, what was cut and why is on the [roadmap](https://zooaiagency.com/roadmap), each line with its commit.

## Official token

**$ZOOAGENCY** is live and trading on Solana, launched via [ClawPump](https://clawpump.tech/tokens/2dZn4npTgAexBYquT3UqQXGiBdZf4F9tDTw419jEoS6B).

```
2dZn4npTgAexBYquT3UqQXGiBdZf4F9tDTw419jEoS6B
```

[Solscan](https://solscan.io/token/2dZn4npTgAexBYquT3UqQXGiBdZf4F9tDTw419jEoS6B) · [Buy on ClawPump](https://clawpump.tech/tokens/2dZn4npTgAexBYquT3UqQXGiBdZf4F9tDTw419jEoS6B) · [DexScreener](https://dexscreener.com/solana/2dZn4npTgAexBYquT3UqQXGiBdZf4F9tDTw419jEoS6B) · [what the token does](https://zooaiagency.com/token)

## What it is

Thousands of coins launch on pump.fun every hour and almost all of them are dead a day later. Traders are going to buy anyway, but a chart cannot show who is on the other side. **ZOOAI X-Ray** can. Paste any token and in about a second you see:

- **The verdict**: avoid, caution or no red flags, with every reason in plain words and the numbers behind it.
- **The dev**: every launch they made, how many they dumped and how fast, since which day it is counted.
- **The first five seconds**: who sniped the launch, which wallets are the dev's own crew, sniper rings, serial snipers, launch bundles, and what they still hold.
- **Who paid for the dev**: the wallet that funded them, the other devs it funds, and wallets that act as one hand.
- **The money map**: funder, dev, snipers and what they sold, and **where the SOL went after the dump**.
- **The tool print**: a rugger swaps wallets, not tools. A fresh wallet launching the way a farm of dumping wallets launches gets flagged, even with no history of its own ([`fingerprint.ts`](apps/node/src/chain/fingerprint.ts)).
- **The operator**: wallets that signed one transaction together share an owner, read from the transaction's own signatures ([`operators.ts`](apps/node/src/chain/operators.ts)).
- **The odds**: the chance the coin climbs past 85 SOL market cap after minute five and the chance the dev dumps later, from two models fitted on pump.fun launches; AUC 0.89 on launches they never saw, and 0.69 on the harder set of launches still trading at minute five.
- **Token rights**: who can still mint, freeze, move or pause it.
- **A swap**: buy or sell right there through Jupiter, signed in your own wallet, nothing custodied. No SOL in the wallet? Fund the buy from another chain through Aurora Intents.
- **How the dev sold**: not just "sold", but when, how much they kept and whether they took back only what they put in, read against 23,184 launches ([`check.ts`](apps/node/src/chain/check.ts)).
- **One operator, many wallets**: launch wallets tied by the same funder, SOL sent between them, shared snipers or a private tool print are read as one operator with one dump record ([`opgraph.ts`](apps/node/src/chain/opgraph.ts)).
- **The links**: the X account, Telegram channel, site and GitHub a coin points to, whether they name it back, how active the repo is, and on demand an AI read of whether the code does what the coin claims ([`claims`](apps/node/src/claims)).
- **Creator fees** paid on the coin, and **early calls** by callers with a good record.
- **Coins launched before we watched**: paste any Raydium, PumpSwap, pump.fun, LaunchLab or Meteora coin and the node reads it from the chain, then follows it live ([`adopt.ts`](apps/node/src/chain/adopt.ts)).

The verdict judges a coin as it is now: a bundle counts while it holds the coin, an established coin with a live pool is read as a market rather than a launch, and with a crowd of buyers in, what most launches look like warns instead of deciding. The rules, with the data behind each: [`check.ts`](apps/node/src/chain/check.ts), [skill.md](https://zooaiagency.com/skill.md).

The same check runs in the Telegram bot [@zooaiagency_bot](https://t.me/zooaiagency_bot), in the [Chrome extension](https://chromewebstore.google.com/detail/zooai-x-ray/jbkieaokkiiajaeclogolieicogbkndl) (on GMGN, Axiom and pump.fun, and next to contract addresses on X) and in a free public API trading agents call before they buy ([`/api/check/<mint>`](https://zooaiagency.com/skill.md)). Every answer carries a `version` and, next to each plain reason, a stable code (`creator_sold`, `funder_ring`, `freeze_authority`, ...) that bots branch on.

## How Solana powers it

```mermaid
flowchart LR
  G["Yellowstone gRPC<br/>pump.fun · PumpSwap · LaunchLab · Meteora · Raydium"] --> T["the tape<br/>every launch and trade, 48 h"]
  T --> H["history.db<br/>tokens 90 d · wallets 360 d"]
  R["Solana RPC (Helius)<br/>holders · funders · transfers out"] --> X
  T --> X["X-Ray · check · odds"]
  H --> X
  X --> U["web · Telegram · extension · API"]
  U --> J["Jupiter swap<br/>signed in the user's wallet"]
  X --> P["x402: 402 -> USDC transfer<br/>verified, settled on Solana"]
  P --> A["trading agents"]
```

- **We read the chain ourselves.** A Yellowstone gRPC stream ([`apps/node/src/chain/pump.ts`](apps/node/src/chain/pump.ts), [`launchpads.ts`](apps/node/src/chain/launchpads.ts)) decodes every pump.fun, PumpSwap, Raydium LaunchLab, Meteora and Raydium AMM v4 / CPMM transaction as it lands, about 5,000 trades a minute; over 1.9 million launches and 475 million trades read so far. No third-party analytics API sits in the loop.
- **Memory.** Every launch stays on the tape for 48 hours; [`history.ts`](apps/node/src/chain/history.ts) keeps what the X-Ray needs for 90 days and each wallet's roles for 360, so a dev cannot start over clean.
- **RPC reads.** Holders, the dev's funder ([`funders.ts`](apps/node/src/chain/funders.ts)) and the SOL that left the dev's wallets after a dump ([`outflows.ts`](apps/node/src/chain/outflows.ts)) are read from Solana RPC on demand.
- **Odds.** [`odds.ts`](apps/node/src/chain/odds.ts) applies two logistic models to what the tape saw in a launch's first five minutes.
- **Odds Lab.** [`lab.ts`](apps/node/src/chain/lab.ts) grades those odds a day later on CoinGecko's onchain candles for the same Solana pools, dead coins included ([above](#zoo-odds-lab-memecoin-odds-you-can-check)).
- **Runner radar.** [`radar.ts`](apps/node/src/chain/radar.ts) scores every launch at minute five with models frozen on 21 Nov 2026. Tested blind on 38,976 launches, its top signals graduated 46% of the time against 1.3% for a random launch. Live for holders at [zooaiagency.com/radar](https://zooaiagency.com/radar) and in the bot.
- **Settlement on Solana.** The swap ([`apps/web/src/components/Swap.tsx`](apps/web/src/components/Swap.tsx)) builds a Jupiter route and the user signs it in their own wallet (Phantom, Solflare, Backpack and any Wallet Standard wallet). A 1% fee in SOL goes to a fee wallet; every six hours a tenth of it buys $ZOOAGENCY back on-chain and the rest goes to the treasury ([`buyback.ts`](apps/node/src/buyback.ts)).

## x402: agents pay per check

A trading agent should ask who is behind a coin before every swap, but an agent cannot fill in a sign-up form or wait for an API key. With [x402](https://x402.org) it does not have to: it calls the endpoint, gets `402 Payment Required`, pays a fraction of a cent in USDC on Solana and gets the report in the same HTTP exchange.

| Route | Price | |
|---|---|---|
| `GET /v1/x402/check/<mint>` | 0.001 USDC | verdict, plain reasons, odds; call it before every swap |
| `GET /v1/x402/xray/<mint>` | 0.01 USDC | the full X-Ray: dev history, who paid the dev, first-seconds wallets, holders, where the SOL went |
| `GET /v1/x402` | free | the menu: network, USDC mint, payee, fee payer, prices |
| `GET /v1/x402/receipts` | free | every sale, with its transaction and the sha256 of the report sold |

How one request goes, on [`north.zooaiagency.com`](https://north.zooaiagency.com/v1/x402) (USDC on Solana mainnet, offered first, and devnet; the client pays on the network it supports):

1. The agent calls the route with no payment and gets `402` with a `PAYMENT-REQUIRED` header (x402 v2, `exact` scheme): amount, USDC mint, payee, fee payer.
2. Its x402 client (the official `@x402/fetch` + `@x402/svm` work as they are) signs a USDC `TransferChecked` and retries with `PAYMENT-SIGNATURE`.
3. The node **verifies** the transfer (amount, mint, payee, simulation) against its own price, never the one the client claims.
4. Only then it **builds the report**. If there is nothing to sell (a token the zoo knows nothing about, a 404, a node error) the transfer is never submitted and expires with its blockhash: **the agent is not charged** (`x402-charged: false`).
5. The node **settles**: it co-signs as fee payer, submits and waits for confirmation. The agent needs USDC only, no SOL. If settlement fails the report is withheld and the reason comes back in a `402`.
6. `200` with the report, the Solana transaction in `PAYMENT-RESPONSE`, and `X-Report-Sha256`. The sale is appended to the node's signed, hash-chained public log (`x402.sale`), so what the zoo said for money can be checked later against what the coin did.

```mermaid
sequenceDiagram
  participant A as Agent (guard.ts)
  participant N as ZOOAI node
  participant S as Solana
  A->>N: GET /v1/x402/check/<mint>
  N-->>A: 402 + PAYMENT-REQUIRED (0.001 USDC, mint, payee, fee payer)
  A->>A: sign USDC TransferChecked (@x402/svm)
  A->>N: retry + PAYMENT-SIGNATURE
  N->>N: verify amount, mint, payee, simulation
  N->>N: build the report (nothing to sell: stop, not charged)
  N->>S: co-sign as fee payer, submit, confirm
  S-->>N: transaction confirmed
  N-->>A: 200 + report + PAYMENT-RESPONSE (tx) + X-Report-Sha256
```

**When a payment fails**, the agent always learns why and is never charged without a report:

| What went wrong | What the node answers | Charged? |
|---|---|---|
| no payment header | `402` with `PAYMENT-REQUIRED`: what to pay, to whom, on which network | no |
| header is not a valid x402 v2 payload, or x402 v1 `X-PAYMENT` | `402`, `invalid_payload` and how to pay | no |
| wrong amount, wrong mint, wrong payee, or the client names its own price | `402` with the verify reason (checked against the route's price, never the client's) | no |
| transfer would fail on chain: not enough USDC, expired blockhash, already used | `402` with the simulation or verify reason | no |
| the zoo knows nothing about the token (verdict `unknown`) | `200`, `x402-charged: false`, the payment is never submitted | no |
| the report fails to build (404, node error) | the error, `x402-charged: false`, the signed transfer expires unused | no |
| settlement fails on Solana | `402` with the settle reason and `PAYMENT-RESPONSE`; the report is withheld | no |
| all good | `200`, report, transaction in `PAYMENT-RESPONSE`, `x402-charged: true`, sale in the public log | 0.001 USDC |

The example agent turns these into plain advice (`explain()` in [`guard.ts`](examples/x402-agent/guard.ts)): fund the wallet, run again, or send a fresh payment. Counters of refused and failed settlements are public in [`/v1/x402/receipts`](https://north.zooaiagency.com/v1/x402/receipts) (`refusedBeforeSettle`, `settleFailed`). Seen live in the [x402 video](https://youtu.be/v1QXsygqGHg): two paid checks on mainnet, one of them [on Solana Explorer](https://explorer.solana.com/tx/ZwiUiYRmA2NejjtzzutnMJ8GsADmQeyoCAfandX9AwBamtEZUdxj73JnRF5MYkmZfGdQ5i3ZKX5a8uYTkyCMUfD).

The node is its own facilitator (the official `@x402/svm` facilitator scheme running in process): no third-party service sits between the agent's money and the report. Code: [`apps/node/src/x402.ts`](apps/node/src/x402.ts), tests for every failure path: [`apps/node/test/x402.test.ts`](apps/node/test/x402.test.ts). A ready agent that refuses the swap on `avoid`: [`examples/x402-agent`](examples/x402-agent). Every sale, live: [zooaiagency.com/x402](https://zooaiagency.com/x402).

```bash
cd examples/x402-agent && npm install
npm run keygen                          # fund the printed address at faucet.circle.com (Solana Devnet USDC)
X402_NETWORK=mainnet npm run guard -- <mint>   # the same with real USDC
npm run guard -- <mint> [<mint> ...]    # 0.001 USDC per check, refuses the swap on avoid
```

## Run it locally

Requires Node.js 22.6+.

```bash
git clone https://github.com/0xNickdev/aiagentzoo && cd aiagentzoo
npm install
npm run build -w @aiagentzoo/sdk

# three nodes on :8781-8783
npm run dev -w @aiagentzoo/node

# the site, mirroring your local nodes
VITE_ZOO_NODES=http://localhost:8781,http://localhost:8782,http://localhost:8783 npm run dev -w @aiagentzoo/web
```

**To read Solana live** (the X-Ray, the check, the odds), the north node needs a Yellowstone gRPC endpoint and a Solana RPC. Copy `apps/node/.env.example` to `.env` and set `SHYFT_GRPC_URL` and `SHYFT_GRPC_TOKEN` (or `ZOO_RELAY_URL` for a relay you run) and `SOLANA_RPC_URL` (Helius recommended: the transfer trace uses its enhanced API). Then open `http://localhost:5173/xray` and paste any token: coins launched before the node started are read back from the chain.

For the in-page swap the site reads `VITE_SOLANA_RPC`, `VITE_SWAP_TREASURY` and `VITE_SWAP_FEE_BPS` at build time; without them the X-Ray works and links out to the terminals instead.

**To sell reports over x402**, give the north node a fee payer and a payee: `X402_FACILITATOR_KEY` (a Solana secret key, JSON byte array or base58, holding a little SOL for fees), `X402_PAY_TO` (the wallet that receives USDC; its USDC account must exist), optionally `X402_NETWORK=mainnet` (devnet by default), `X402_RPC_URL` and `X402_PUBLIC_URL`. To take real USDC alongside, add `X402_MAINNET_KEY` and `X402_MAINNET_PAY_TO` (and `X402_MAINNET_RPC_URL`, else `SOLANA_RPC_URL`): mainnet is then offered first and devnet second. Without them the x402 routes answer 404 and everything else runs.

Tests: `npm test` (node and SDK), `npm run typecheck`.

## API

| Method | Path | |
|---|---|---|
| `GET` | `/v1/check/:mint` | the verdict, reasons and odds; free, rate-limited; `?holders=1` reads holders too |
| `GET` | `/v1/xray/:mint` | the full X-Ray: dev, first-seconds wallets, funders, holders, money map |
| `GET` | `/v1/check/record` | how the verdicts held up against what the coins did |
| `POST` | `/v1/check/key` | a holder key (sign with a wallet holding 500k $ZOOAGENCY): ten times the limits |
| `GET` | `/v1/wallet/:address` | a wallet's launches, snipes and roles |
| `GET` | `/v1/chain/tools` · `/v1/chain/creator/:wallet` | tool prints, a creator's record |
| `GET` | `/v1/x402` · `/v1/x402/receipts` | the x402 menu and every sale |
| `GET` | `/v1/x402/check/:mint` · `/v1/x402/xray/:mint` | paid per request in USDC over x402 |
| `GET` | `/v1/buybacks` | every buyback run of the swap fee, with its transactions |
| `GET` · `POST` | `/v1/radar` | runner radar signals: live for holders (wallet sign-in), an hour late for everyone else |
| `POST` | `/v1/radar/webhooks` | holders register an https URL: every radar signal POSTed the moment it fires, signed `x-zoo-signature: t=...,v1=HMAC-SHA256(secret, t.body)` |
| `GET` | `/v1/claims/:mint` | the links a coin points to (X, Telegram, site, GitHub) and whether they name it back |
| `POST` | `/v1/claims/:mint/build` | AI check of the GitHub code against what the coin claims (holders) |
| `GET` | `/v1/lab/calibration` · `/v1/lab/backtest` | the Odds Lab: odds graded on CoinGecko candles, strategy replay with costs |
| `GET` | `/v1/lab/screen` · `/v1/lab/field` · `/v1/lab/sample` | the screener, every graded launch in one list, a random sample to verify |
| `POST` | `/mcp` | Model Context Protocol (Streamable HTTP): `pre_trade_check`, `token_verdict`, `token_market`, `odds_record`, `backtest_strategy` |
| `GET` | `/v1/chain/odds-record` | every launch's minute-five odds, graded a day later on our own stream |
| `GET` | `/v1/chain/operators/:wallet` · `/v1/chain/smart` | the operator a launch wallet belongs to; smart wallets by realized profit |

For agents: [skill.md](https://zooaiagency.com/skill.md).

## Security model

- **Nothing is custodied.** Swaps are signed in the user's own wallet; the node never holds a user's key.
- **The buyback reads before it signs.** Before the fee wallet signs a Jupiter swap, a dry run must show one signer, no more SOL out than the buy plus fees, and at least the quote's minimum delivered to the treasury ([`buyback.ts`](apps/node/src/buyback.ts)).
- **x402 never charges for nothing.** A payment is verified against the node's own price and only settled once the report exists.
- **Rate limits per caller**, holder keys stored as hashes only.

## Repository

| Path | |
|---|---|
| [`packages/sdk`](packages/sdk) | `@aiagentzoo/sdk`: the runtime the nodes are built on (signed, hash-chained log, budgets) |
| [`apps/node`](apps/node) | the node: the Solana stream ([`src/chain/stream.ts`](apps/node/src/chain/stream.ts)), the tape, X-Ray and check ([`check.ts`](apps/node/src/chain/check.ts)), odds, tool prints, operators, x402 ([`src/x402.ts`](apps/node/src/x402.ts)), the HTTP API by area ([`src/routes`](apps/node/src/routes)), Telegram bot, buyback |
| [`apps/web`](apps/web) | the site: X-Ray, Odds Lab, live feed, contests, Caller Truth, real volume, roadmap, token page |
| [`apps/extension`](apps/extension) | the Chrome extension |
| [`examples`](examples) | an x402 agent that pays per check and refuses the swap on avoid |
| [`onchain`](onchain) | an early Anchor experiment on devnet (paying agents per feed); the live service does not use it |
| [`docs`](docs) | running a node, protocol, economics, security |

## Roadmap

Live at [zooaiagency.com/roadmap](https://zooaiagency.com/roadmap): every build shipped with the commit that shipped it, everything cut with the reason, what is running now and what is next.

| | |
|---|---|
| Done | X-Ray, check and odds; live feed; Telegram bot; Chrome extension; free API and x402 pay-per-check; claims and build check; $ZOOAGENCY token launch via ClawPump; Best Consumer App win |
| Running | runner radar (signals at minute five, graded in public) |
| Next | the Encode Club x Solana accelerator, then Pro |

## Token

**$ZOOAGENCY** launched on [ClawPump](https://www.clawpump.tech) (CA `2dZn4npTgAexBYquT3UqQXGiBdZf4F9tDTw419jEoS6B`). Using the site, the bot and the API is free.

Two separate money flows touch the token:

| Flow | Where it comes from | What happens to it |
|---|---|---|
| Creator fees | ClawPump pays the token's creator fees from trading on the token | 61.5% buys $ZOOAGENCY back and burns it, automatically on ClawPump; 38.5% is kept for the project |
| Swap fee | the 1% fee in SOL on swaps made through our X-Ray swap | every six hours a tenth buys $ZOOAGENCY into the treasury (not burned), the rest goes to the treasury as SOL; every run is listed at [canyon.zooaiagency.com/v1/buybacks](https://canyon.zooaiagency.com/v1/buybacks) ([`buyback.ts`](apps/node/src/buyback.ts)) |

Holding 500,000+ $ZOOAGENCY: the weekly contest, Telegram alerts 10 minutes first, radar pings in the bot, and a key with ten times the API limits (1,200 checks and 300 x-rays a minute). When Pro opens it can be paid in USDC or in $ZOOAGENCY at 25% off; every $ZOOAGENCY paid is burned and a growing cut of the USDC buys back and burns. All of it on one page: [zooaiagency.com/token](https://zooaiagency.com/token).

## Disclaimer

Verdicts, odds, radar signals and wallet labels are automated reads of public Solana chain data. They are not investment advice and not a call to buy or sell any token. Do your own research: no red flags today does not mean none tomorrow.

## Contributing

Issues and PRs are welcome. Run `npm run typecheck && npm test` before opening a PR. New data sources and checks are the most useful places to start.

## License

[MIT](LICENSE)
