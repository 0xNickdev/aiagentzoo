// Replays groups of mints on a local copy of lab.db (CoinGecko candles), no network and no load on the node.
//   node scripts/radar-v3/local-replay.mjs lab.db groups.json
import { readFileSync } from "node:fs";
import { Lab } from "../../apps/node/src/chain/lab.ts";
import { backtest, DEFAULT_STRATEGY } from "../../apps/node/src/chain/lab-api.ts";

const [dbPath, groupsPath] = process.argv.slice(2);
const lab = new Lab(dbPath, "unused");
const groups = JSON.parse(readFileSync(groupsPath, "utf8"));
for (const entry of [6, 8]) {
  console.log(`entry minute ${entry}`);
  for (const [name, mints] of Object.entries(groups)) {
    const set = new Set(mints);
    const b = backtest(lab, { ...DEFAULT_STRATEGY, minP: 0, entryMin: entry }, (m) => set.has(m));
    console.log(`  ${name.padEnd(9)} ${String(b.trades).padStart(5)} trades  won ${String(b.beforeCosts?.winRate ?? "-").padStart(5)}%  gross ${String(b.beforeCosts?.meanPct ?? "-").padStart(6)}%  net ${String(b.meanPct).padStart(6)}%  median ${b.medianPct}`);
  }
}
