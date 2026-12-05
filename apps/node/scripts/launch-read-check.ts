/**
 * Reads old coins the way the adopter does when someone x-rays them, launch included, and prints what the tape makes
 * of it: the first-second wallets, the launch bundle, the bundlers, the churn and how far the launch read reached.
 *   HELIUS_API_KEY=... node scripts/launch-read-check.ts <mint> [<mint> ...]
 * Costs about 10 Helius credits per 100 launch transactions read (3,000 at most a coin) plus the usual read-back.
 */
import { Adopter, historyRpc, historyUrl } from "../src/chain/adopt.ts";
import { checkToken } from "../src/chain/check.ts";
import { PumpTape } from "../src/chain/pump.ts";
import { rpcRead } from "../src/holders.ts";

const url = historyUrl();
if (!url) throw new Error("set HELIUS_API_KEY (or a Helius SOLANA_RPC_URL)");
const mints = process.argv.slice(2);
for (const mint of mints) {
  const tape = new PumpTape();
  const started = Date.now();
  const a = new Adopter(tape, { rpc: (m, p) => rpcRead(m, p), history: historyRpc(url), log: (m) => console.log(`  ${m}`) });
  const s = await a.ensure(mint, 60_000);
  await a.idle();
  const t = tape.token(mint);
  if (!t) {
    console.log(`${mint}: ${JSON.stringify(s)}`);
    continue;
  }
  const f = t.facts;
  const c = checkToken(mint, t);
  console.log(`\n${t.symbol || "?"} ${mint}  (${Math.round((Date.now() - started) / 1000)} s)`);
  console.log(`  dev ${t.creator}, launched ${new Date(t.createdAt).toISOString()}`);
  console.log(`  launch read: ${JSON.stringify(f.launch)}`);
  console.log(`  curve buys ${f.buys} · sells ${f.sells} · buyers ${f.buyers}; pool buys ${f.ammBuys} · sells ${f.ammSells}${f.graduated ? " (graduated)" : ""}`);
  console.log(`  first 5 s: ${f.earlyWallets} wallets, took ${f.earlyShare}, hold ${f.earlyHeld}`);
  console.log(`  launch block: ${f.bundleWallets} wallets, ${f.bundleShare} of supply; bundlers ${f.bundlers} (hold ${f.bundlersHeld}, peak ${f.bundlersPeak})`);
  console.log(`  churn ${f.washShare} · bumps ${f.bumps} · crew ${f.creatorCrew} · ring ${f.ringWallets} · serial ${f.serialSnipers} · dev sold ${f.creatorSold}`);
  console.log(`  verdict ${c.verdict}: ${c.reasons.join(" | ")}`);
  for (const e of (tape.earlyOf(mint) ?? []).slice(0, 5)) console.log(`    ${e.wallet} took ${e.bought} holds ${e.held} at +${e.afterSec}s${e.bundle ? " bundle" : ""}`);
}
