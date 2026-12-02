/**
 * Check the Odds Lab with your own CoinGecko key: no node, no stream, no other keys.
 *
 *   COINGECKO_API_KEY=... npm run lab:verify -w @aiagentzoo/node              (a paid or hackathon key)
 *   COINGECKO_API_KEY=... npm run lab:verify -w @aiagentzoo/node -- --demo    (a free Demo key, slower)
 *   options: --n 100 (launches to re-read), --from https://north.zooaiagency.com
 *
 * 1. Takes a random sample of graded launches from our public API: each one's odds at minute five (stored the moment
 *    they were made) and the peak the lab found.
 * 2. Reads every one of them again from CoinGecko's onchain API with YOUR key, exactly as the lab does.
 * 3. Compares each peak with ours, then grades the odds and replays the default strategy on your copy of the candles.
 *
 * If our numbers were made up, the peaks would not match.
 */
import { Lab, LAB, RUNG_SOL } from "../src/chain/lab.ts";
import { backtest, calibration, DEFAULT_STRATEGY } from "../src/chain/lab-api.ts";

const arg = (k: string, d: string) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1]! : d;
};
const key = process.env.COINGECKO_API_KEY ?? "";
if (!key) {
  console.error("Set COINGECKO_API_KEY (a CoinGecko API key; add --demo for a free Demo key).");
  process.exit(1);
}
const demo = process.argv.includes("--demo");
const n = Math.max(1, Math.min(500, Number(arg("n", "100"))));
const from = arg("from", "https://north.zooaiagency.com");

interface Published {
  mint: string;
  symbol: string;
  createdAt: number;
  p: number[];
  cap5Sol: number | null;
  buyers5: number;
  solUsd: number;
  peakUsd: number | null;
  listed: boolean;
}

const r = await fetch(`${from}/v1/lab/sample?n=${n}`);
if (!r.ok) throw new Error(`${from} answered ${r.status}`);
const { coins } = (await r.json()) as { coins: Published[] };
console.log(`${coins.length} graded launches sampled from ${from}; reading them again from CoinGecko with your key${demo ? " (Demo, about 30 calls a minute)" : ""}...`);

const lab = new Lab(":memory:", key, fetch, { demo });
for (const c of coins) lab.queue({ mint: c.mint, symbol: c.symbol, createdAt: c.createdAt, p: c.p, cap5Sol: c.cap5Sol, buyers5: c.buyers5, solUsd: c.solUsd });
const t0 = Date.now();
let done = 0;
while (done < coins.length) {
  const got = await lab.read(Date.now(), 25);
  const step = got.read + got.missing;
  if (!step) break; // the key's budget ran out: what was read is compared below
  done += step;
  process.stdout.write(`\r  read ${done} of ${coins.length} (${Math.round((Date.now() - t0) / 1000)} s)`);
}
console.log();

// Peaks: ours against yours. Coins traded after the lab read them can only have more candles now, never fewer, so a
// small share of later or higher peaks is expected; the rest must match.
const mine = new Map(
  (lab.db.prepare("SELECT mint, peak_usd, status FROM lab_coins").all() as Array<{ mint: string; peak_usd: number | null; status: string }>).map((x) => [x.mint, x]),
);
let same = 0;
let compared = 0;
const off: string[] = [];
for (const c of coins) {
  const m = mine.get(c.mint);
  if (!m || m.status === "queued") continue;
  compared++;
  const a = c.peakUsd ?? 0;
  const b = m.peak_usd ?? 0;
  const ok = c.listed === (m.status === "read") && ((a === 0 && b === 0) || (a > 0 && Math.abs(b - a) / a < 0.02));
  if (ok) same++;
  else if (off.length < 8) off.push(`  ${c.symbol.padEnd(14)} ours $${Math.round(a).toLocaleString("en-US")}  yours $${Math.round(b).toLocaleString("en-US")}  ${c.mint}`);
}
console.log(`\nPeaks after minute five: ${same} of ${compared} match within 2%.`);
if (off.length) console.log(`Different (a coin can trade again after we read it):\n${off.join("\n")}`);

const cal = calibration(lab);
console.log(`\nYour grading of these ${cal.coins} launches (CoinGecko candles; unlisted coins count as failed):`);
for (const [k, rung] of cal.rungs.entries()) {
  const top = rung.bins.filter((b) => b.coins).slice(-1)[0];
  console.log(`  line ${RUNG_SOL[k]} SOL: base rate ${((rung.base ?? 0) * 100).toFixed(1)}%, AUC ${rung.auc ?? "-"}${top ? `, top band ${(top.from * 100).toFixed(0)}-${(top.to * 100).toFixed(0)}%: ${top.coins} coins, ${(top.actual * 100).toFixed(0)}% passed` : ""}`);
}
const bt = backtest(lab, DEFAULT_STRATEGY);
console.log(
  `\nDefault replay (odds >= ${DEFAULT_STRATEGY.minP * 100}% on the ${RUNG_SOL[DEFAULT_STRATEGY.rung]} SOL line, buy at minute ${DEFAULT_STRATEGY.entryMin}, half at 1.5x, half at 2x, stop -${DEFAULT_STRATEGY.stop * 100}%, trailing stop ${(DEFAULT_STRATEGY.trail ?? 0) * 100}% under the high, ${DEFAULT_STRATEGY.feePct}% fee a fill plus slippage): ${bt.trades} trades, mean ${bt.meanPct}%, won ${bt.winRate ?? "-"}%.`,
);
console.log(`A sample of ${n} is small; the full record is at https://zooaiagency.com/lab. Collector settings: ${LAB.windowSec / 3600} h of minute candles per coin, up to 3 pools.`);
