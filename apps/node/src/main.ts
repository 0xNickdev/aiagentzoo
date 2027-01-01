import { closeSync, existsSync, openSync, readFileSync, renameSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { Enclosure, FeedLedger, HttpTransport, PeerDirectory, PublicLog } from "@aiagentzoo/sdk";
import { nightWatch } from "./agents/nightWatch.ts";
import { loadConfig } from "./config.ts";
import { keepQuotePools } from "./chain/quotes.ts";
import { GuestHouse } from "./guests.ts";
import { startTelegram } from "./telegram.ts";
import { startWatchdog, WATCHDOG_UA } from "./watchdog.ts";
import { nameTimers, noteWork, track } from "./stalls.ts";
import { agentOfWeek, canyonStats, leaderboard, oddsRecord } from "./stats.ts";
import { PassportIndex } from "./passport.ts";
import { createNodeServer } from "./server.ts";
import { allTools, chainClean, setOddsOutside } from "./sources.ts";
import { startPumpStream, startRelayFeed, tape } from "./chain/pump.ts";
import { PoolMetaQueue } from "./chain/poolMeta.ts";
import { Adopter, adoption, historyRpc, historyUrl, patient } from "./chain/adopt.ts";
import { HistoryStore, startHistory } from "./chain/history.ts";
import { OperatorGraph, openOpGraphDb } from "./chain/opgraph.ts";
import { SmartWallets, WalletLedger } from "./chain/walletpnl.ts";
import { startBackground, startPrintFeed } from "./chain/background.ts";
import { exchangeOf, launcherOf } from "./chain/exchanges.ts";
import { catchUpPinned, seedPinned } from "./chain/replay.ts";
import { CabalIndex, startCabals } from "./chain/cabals.ts";
import { labels } from "./chain/labels.ts";
import { SideWallets } from "./chain/sidewallets.ts";
import { oddsOutsideOf } from "./routes/check.ts";
import { OddsRecord, setOddsRecord } from "./chain/odds-record.ts";
import { LAB, Lab } from "./chain/lab.ts";
import { labOf, setLab } from "./chain/lab-api.ts";
import { LabReader, setLabReader } from "./chain/lab-reader.ts";
import { hash32 } from "./chain/pumpHelpers.ts";
import { oddsOf } from "./chain/odds.ts";
import { type FundCluster, fundClusterOf } from "./chain/fund-clusters.ts";
import { Mentions } from "./chain/mentions.ts";
import { lineage } from "./chain/lineage.ts";
import { feedBody, warmFeed } from "./chain/feed.ts";
import { writeMarks } from "./chain/marks.ts";
import { markField } from "./chain/earlycalls.ts";
import { curveCap, Radar } from "./chain/radar.ts";
import { sizeBucketsOf } from "./chain/organic.ts";
import { bumpsOf, capAtMs, type Staircase, staircaseOf } from "./chain/radar-trades.ts";
import { holderReport, holdersEnabled } from "./chain/holders.ts";
import { solUsd } from "./chain/price.ts";
import { crowdPayload, ctoPayload, signalPayload, Webhooks } from "./webhooks.ts";
import { CtoWatch } from "./chain/cto.ts";
import { signalCard } from "./chain/live-odds.ts";
import { CrowdBook, crowdFires, crowdOf, CrowdSignals } from "./chain/crowd.ts";
import { isHolder } from "./holders.ts";
import { setCrowd, setCto, setLedger, setWebhooks } from "./routes/radar.ts";
import { LedgerReader } from "./chain/radar-ledger-reader.ts";
import { readTotalsOffThread } from "./chain/history-totals.ts";
import { type HardFacts, transferShareOf } from "./chain/radar.ts";
import { RadarV2, type V2Row } from "./chain/radar-v2.ts";
import { V2HistoryReader } from "./chain/radar-v2-reader.ts";
import type { RadarRecord } from "./chain/radar-record.ts";
import { earlyCallsAt, startCallers } from "./routes/calls.ts";
import { startPools } from "./routes/pools.ts";
import { socials } from "./chain/socials.ts";
import { notifyGraded } from "./notify.ts";
import { rpcRead, TOKEN_MINT, TOKEN_POOL } from "./holders.ts";
import { startBuyBot } from "./buybot.ts";
import { buybackView, startBuyback } from "./buyback.ts";
import { openDatabase, SqliteLogStore, SqliteStateStore } from "./sqlite.ts";
import { laneFromEnv } from "./x402.ts";

// Every timer set from here on carries its file and line into the stall log.
nameTimers();

// A forgotten promise must not take a live node down: log it and keep serving.
process.on("unhandledRejection", (reason) => console.error(`unhandled rejection: ${(reason as Error)?.stack ?? String(reason)}`));

const config = loadConfig();
const db = openDatabase(join(config.dataDir, "node.db"));

// No model: every kept feature runs on the chain, rules and arithmetic (2026-11-20). OPENAI_API_KEY and ZOO_MODEL are no
// longer read. The one exception is the holders' on-request code check on the marsh (claims/build.ts), which reads
// ANTHROPIC_API_KEY and ZOO_BUILD_MODEL there only.

// Free by default: no feed, no stake.
// ZOO_FEED_MODE=credits switches on the old internal credit ledger, kept for the agent network's tests.
const ledger = config.feedMode === "credits" ? new FeedLedger() : undefined;
ledger?.deposit(config.keeper, config.feedGrant, "boot-grant");

// The north node streams the chain; others read its fresh clean launches over the private network.
const northPeerUrl = config.peers.find((p) => p.id === "north.zoo")?.url;

const enclosure = new Enclosure({
  node: { id: config.id, identity: config.identity, operator: config.operator },
  name: config.name,
  keeper: config.keeper,
  store: new SqliteStateStore(db),
  log: new PublicLog(new SqliteLogStore(db)),
  ledger,
  peers: new PeerDirectory(config.peers),
  transport: new HttpTransport(),
  tools: [...allTools, chainClean(northPeerUrl)],
  agents: nightWatch({
    role: config.role,
    nodes: config.nodes,
    briefAt: config.briefAt,
    scanEveryMs: config.scanEveryMs,
    obsCap: Number(process.env.ZOO_OBS_CAP ?? 4000),
  }),
});

if (ledger) await enclosure.lockStake();
enclosure.start();

// The north node reads pump.fun straight from Solana when a Yellowstone stream is configured.
// Loud chain moments outlive a restart, so anything a post names can still be checked.
const momentsFile = join(config.dataDir, "chain-moments.json");
// The whole tape too, every few minutes and on the way down, so a deploy does not cost two days of history.
const tapeFile = join(config.dataDir, "chain-tape.json");
// Who funded which creator: slow to learn (RPC calls), so it is kept too.
const lineageFile = join(config.dataDir, "chain-lineage.json");
const socialsFile = join(config.dataDir, "chain-socials.json");
// Who funded the first-second wallets: slow to learn (RPC calls), so it is kept too.
const sideFile = join(config.dataDir, "chain-sidewallets.json");
const sideWallets = new SideWallets(labels);
/**
 * The five-minute save, without the stall: the tape goes to disk a few hundred tokens at a time and every request
 * waiting gets its turn between the pieces. The save on the way down stays the plain one below, since nothing waits then.
 */
let saving = false;
const saveTapeGently = async () => {
  if (saving) return;
  saving = true;
  const breathe = () => new Promise<void>((r) => setImmediate(r));
  try {
    const tmp = `${tapeFile}.part`;
    const fd = openSync(tmp, "w");
    try {
      const pieces = tape.snapshotChunks(100);
      for (;;) {
        const from = Date.now();
        const next = pieces.next();
        if (next.done) break;
        writeSync(fd, next.value);
        noteWork("tape save", from);
        await breathe();
      }
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, tapeFile);
    // The loud moments, in pieces too (written whole every minute they held north 2 s, 30 Dec).
    const mfd = openSync(`${momentsFile}.tmp`, "w");
    try {
      for (const piece of tape.dumpChunks()) {
        const from = Date.now();
        writeSync(mfd, piece);
        noteWork("moments save", from);
        await breathe();
      }
    } finally {
      closeSync(mfd);
    }
    renameSync(`${momentsFile}.tmp`, momentsFile);
    for (const step of saveSteps) {
      await breathe();
      step();
    }
  } finally {
    saving = false;
  }
};
/** Everything kept beside the tape, one file a step, so the gentle save can let requests through between them. */
const saveSteps: Array<() => void> = [
  () => {
    writeFileSync(`${sideFile}.tmp`, sideWallets.snapshot());
    renameSync(`${sideFile}.tmp`, sideFile);
  },
  () => {
    writeFileSync(`${lineageFile}.tmp`, lineage.snapshot());
    renameSync(`${lineageFile}.tmp`, lineageFile);
  },
  () => {
    writeFileSync(`${socialsFile}.tmp`, socials.snapshot());
    renameSync(`${socialsFile}.tmp`, socialsFile);
  },
];
const saveTape = () => {
  // In pieces, not tape.snapshot(): past ~512 MB the whole tape is too long for one string and the save on the way down threw.
  const fd = openSync(`${tapeFile}.tmp`, "w");
  try {
    for (const piece of tape.snapshotChunks(100)) writeSync(fd, piece);
  } finally {
    closeSync(fd);
  }
  renameSync(`${tapeFile}.tmp`, tapeFile);
  writeFileSync(`${momentsFile}.tmp`, tape.dump());
  renameSync(`${momentsFile}.tmp`, momentsFile);
  for (const step of saveSteps) step();
};
if (config.role === "north") {
  // Every trade on $ZOOAGENCY's pool, for the buy bot in the holders' group.
  tape.follow(TOKEN_MINT, TOKEN_POOL);
  // $ZOOAGENCY is kept on the tape for good, not for two days: its x-ray reads what happens now, not a launch-day snapshot.
  tape.pin(TOKEN_MINT);
  if (existsSync(momentsFile)) tape.restore(readFileSync(momentsFile, "utf8"));
  if (existsSync(tapeFile)) console.log(`[${config.id}] tape restored: ${tape.load(readFileSync(tapeFile))} tokens`);
  // A coin launched straight into a Raydium pool comes with no name, symbol or supply: read from the chain afterwards.
  const poolMeta = new PoolMetaQueue((method, params) => patient(() => rpcRead(method, params)), (mint, meta) => void tape.fillMeta(mint, meta));
  tape.onPoolLaunch = (mint) => poolMeta.add(mint);
  // A coin asked about that launched before the stream watched: read from the chain once, then followed live.
  // With a Helius key its launch is read too, oldest first: up to ADOPT_LAUNCH_TXS transactions (3,000 by default, 10
  // credits per 100, so about 300 credits a coin at most).
  const launchUrl = historyUrl();
  // Pools against USDC, WBTC or a tokenized stock the x-ray adopted: still read in SOL after a restart.
  keepQuotePools(join(config.dataDir, "quote-pools.json"));
  adoption.current = new Adopter(tape, {
    rpc: (method, params) => rpcRead(method, params),
    ...(launchUrl ? { history: historyRpc(launchUrl, fetch, (m) => console.log(`[${config.id}] launch read: ${m}`)), launchTxs: Number(process.env.ADOPT_LAUNCH_TXS) || 3_000 } : {}),
    log: (m) => console.log(`[${config.id}] ${m}`),
  });
  setTimeout(() => void adoption.current?.resume().catch(() => {}), 30_000).unref();
  if (existsSync(lineageFile)) console.log(`[${config.id}] lineage restored: ${lineage.load(readFileSync(lineageFile, "utf8"))} creators`);
  if (existsSync(sideFile)) console.log(`[${config.id}] side wallets restored: ${sideWallets.load(readFileSync(sideFile, "utf8"))} wallets`);
  // Every launch's first-second and launch-block wallets, traced to their funder a minute and a half in.
  {
    const previous = tape.onMoment;
    tape.onMoment = (e) => {
      previous?.(e);
      if (e.kind === "launch" || e.kind === "serial") {
        setTimeout(() => {
          const early = (tape.earlyOf(e.mint) ?? []).slice(0, 10).map((w) => w.wallet);
          const bundle = (tape.token(e.mint)?.bundle ?? []).slice(0, 6).map((b) => b.wallet);
          sideWallets.enqueue([...new Set([...early, ...bundle])]);
        }, 90_000).unref();
      }
    };
  }
  sideWallets.start(Number(process.env.ZOO_SIDE_GAP_MS ?? 500));
  // The odds' track record: every launch's odds at minute five, graded a day later against what its cap did.
  {
    const rec = new OddsRecord(join(config.dataDir, "odds-record.json"));
    setOddsRecord(rec);
    // The coins due are found first, then read one at a time with the thread handed back between them: read in one go
    // they held north over a second every 30 s (29 Dec).
    let oddsBusy = false;
    setInterval(() => {
      if (oddsBusy) return;
      oddsBusy = true;
      void (async () => {
        const now = Date.now();
        // Off the recent launches list: walking every mint on the tape for them held north over a second (30 Dec).
        const due = tape.launchedWithin(5 * 60_000, 7 * 60_000, now).filter(([mint]) => !rec.has(mint));
        for (const [mint, born] of due) {
          await new Promise<void>((r) => setImmediate(r));
          track("odds record", () => {
            const creator = tape.netTokensOf(mint).creator;
            if (!creator) return;
            const read = tape.oddsInputs(mint, oddsOutsideOf(mint, creator, lineage.funderOf(creator) ?? null), Date.now());
            if (!read || read.at !== "5min") return;
            const o = oddsOf(read.inputs, read.at);
            rec.log(mint, born + 5 * 60_000, [o.run, ...o.ladder.map((l) => l.p)]);
          });
        }
      })()
        .catch((error) => console.log(`[${config.id}] odds record not written: ${(error as Error).message}`))
        .finally(() => (oddsBusy = false));
    }, 30_000).unref();
    setInterval(() => {
      try {
        const n = rec.grade(Date.now(), (m) => tape.peakOf(m));
        rec.save();
        if (n) console.log(`[${config.id}] odds record: ${n} calls graded`);
      } catch (error) {
        console.log(`[${config.id}] odds record not graded: ${(error as Error).message}`);
      }
    }, 10 * 60_000).unref();
  }
  // ZOO Odds Lab: launches a day old are queued with their minute-five odds, then read from CoinGecko's onchain API
  // (pools and minute candles) to be graded and backtested on data that is not ours. Needs COINGECKO_API_KEY.
  if (process.env.COINGECKO_API_KEY) {
    const lab = new Lab(join(config.dataDir, "lab.db"), process.env.COINGECKO_API_KEY);
    setLab(lab);
    // The page's reads (calibration, field, screener, backtest) on their own thread, so they never hold up the node.
    setLabReader(new LabReader(join(config.dataDir, "lab.db")));
    // Once: the minute-five readings already in the marks file, from the lab's first launches on.
    void lab
      .backfillMarks(join(config.dataDir, "chain-marks.jsonl"), Date.UTC(2026, 10, 29))
      .then((n) => n && console.log(`[${config.id}] lab: ${n} minute-five readings backfilled`))
      .catch((e: Error) => console.log(`[${config.id}] lab backfill failed: ${e.message}`));
    let labBusy = false;
    const labDecided = new Set<string>();
    const labTick = async () => {
      if (labBusy) return;
      labBusy = true;
      try {
        const now = Date.now();
        const usd = solUsd();
        let queued = 0;
        for (const mint of labDecided) if (tape.createdAtOf(mint) === null) labDecided.delete(mint);
        if (usd) {
          let n = 0;
          for (const mint of tape.mints()) {
            // A tick walks two days of launches: the loop is handed back every few hundred, and a launch decided once
            // (queued, sampled out or not read at minute five) is not read again.
            if (++n % 300 === 0) await new Promise<void>((r) => setImmediate(r));
            if (labDecided.has(mint)) continue;
            const born = tape.createdAtOf(mint);
            if (born === null || now - born < LAB.minAgeMs) continue;
            if (now - born > LAB.maxAgeMs || lab.has(mint)) {
              labDecided.add(mint);
              continue;
            }
            labDecided.add(mint);
            const creator = tape.netTokensOf(mint).creator;
            if (!creator) continue;
            const read = tape.oddsInputs(mint, oddsOutsideOf(mint, creator, lineage.funderOf(creator) ?? null), now);
            if (!read || read.at !== "5min") continue;
            // Every launch with a crowd, and one in ten of the rest: the dead are counted, at a sample, with their weight known.
            const b5 = read.inputs.buyers5;
            if (b5 < 10 && hash32(mint) % 10 !== 0) continue;
            const o = oddsOf(read.inputs, read.at);
            lab.queue({ mint, symbol: tape.token(mint)?.symbol ?? "", createdAt: born, p: o.raw ? [o.raw.run, ...o.raw.ladder] : [o.run, ...o.ladder.map((l) => l.p)], cap5Sol: tape.capAt5Of(mint), buyers5: b5, solUsd: usd });
            queued++;
          }
        }
        const r = await lab.read(now);
        if (queued || r.read || r.missing) console.log(`[${config.id}] lab: ${queued} queued, ${r.read} read from CoinGecko, ${r.missing} not listed there`);
      } catch (error) {
        console.log(`[${config.id}] lab not read: ${(error as Error).message}`);
      } finally {
        labBusy = false;
      }
    };
    setTimeout(() => void labTick(), 3 * 60_000).unref();
    setInterval(() => void labTick(), 10 * 60_000).unref();
  }
  // The bot's chain.facts read the odds with the same outside inputs as the check (item 15).
  setOddsOutside((mint) => {
    const creator = tape.netTokensOf(mint).creator;
    return creator ? oddsOutsideOf(mint, creator, lineage.funderOf(creator) ?? null) : null;
  });
  // A creator traced every 250 ms by default, about 3 RPC calls each; ZOO_TRACE_GAP_MS slows it for a smaller RPC plan.
  lineage.start(Number(process.env.ZOO_TRACE_GAP_MS ?? 250));
  if (existsSync(socialsFile)) console.log(`[${config.id}] socials restored: ${socials.load(readFileSync(socialsFile, "utf8"))} launches`);
  // Each new launch's metadata, for the X accounts and Telegram groups it links to.
  socials.start(Number(process.env.ZOO_SOCIALS_PER_SEC ?? 1));
  setInterval(() => {
    void saveTapeGently().catch((error) => console.log(`[${config.id}] tape not saved: ${(error as Error).message}`));
  }, 5 * 60_000).unref();
  // The feed stamps a coin with the cap it first showed at; built here too, so the stamp does not wait for a reader.
  setInterval(() => {
    void warmFeed(() => new Promise<void>((r) => setImmediate(r)))
      .then(() => feedBody())
      .catch((error) => console.log(`[${config.id}] feed not built: ${(error as Error).message}`));
  }, 15_000).unref();
  // How each launch stood one, two, three, five and twenty minutes in (every 10 s, so the early ones land on time), and the verdict it had then: kept to test rules against later.
  let marking = false;
  setInterval(() => {
    if (marking) return;
    marking = true;
    void writeMarks(join(config.dataDir, "chain-marks.jsonl"), Date.now(), (row, info) => track("mark", () => {
        // The lab keeps the minute-five reading of every launch for its screener.
        if (row.min === 5) {
          try {
            labOf()?.mark(row as Parameters<Lab["mark"]>[0]);
          } catch {
            /* the mark stands without it */
          }
          // The crowd read of every launch at minute five, once the book is built: kept in the lab, a signal when it fires.
          if (crowdBook?.size && crowdSignals && !info.skip) {
            try {
              const c = crowdOf(tape.firstBuyersOf(row.mint, 2_000), crowdBook);
              const cap5 = row.graduated ? null : curveCap(row.curveSol);
              const fired = crowdFires(c, cap5, Boolean(row.graduated));
              if (c.experienced) labOf()?.crowd(row.mint, c, fired);
              if (fired && !crowdSignals.has(row.mint)) crowdSignals.add({ mint: row.mint, symbol: info.symbol, createdAt: row.createdAt, at: row.at ?? Date.now(), capAtSignal: Math.round(cap5! * 10) / 10, crowd: c });
            } catch (error) {
              console.log(`[${config.id}] crowd not read: ${(error as Error).message}`);
            }
          }
        }
        if (!radar) return;
        // A candidate at minute twenty: its first 100 buyers as they stand now go to the slim buyer record (written in
        // the worker), and how many of the first 30 still hold feeds the organic label.
        let held30: { held: number; of: number } | null = null;
        let chainAge: { fresh: number; known: number } | null = null;
        let sizes: { top3: number; of: number } | null = null;
        let stairs: Staircase | null = null;
        let caps: { cap10: number | null; cap15: number | null } | null = null;
        let bumps: { pairs: number; wallets: number } | null = null;
        let fund: FundCluster | null = null;
        // A candidate, or a coin the model passed over that the minute-20 rule alone would confirm: both read the hard stops.
        const due20 = row.min === 20 && (radar.has(row.mint) || radar.ruleDue(row));
        if (due20) {
          try {
            // The per-trade record from minute 5: staircase features here, the rows to history.db in the worker.
            const trades = tape.takeTrades(row.mint);
            stairs = staircaseOf(trades);
            if (trades.length) {
              caps = { cap10: capAtMs(trades, 10 * 60_000), cap15: capAtMs(trades, 15 * 60_000) };
              bumps = bumpsOf(trades);
            }
            if (trades.length) background?.send({ t: "trades", mint: row.mint, at: row.at, rows: trades });
          } catch (error) {
            console.log(`[${config.id}] radar trades not read: ${(error as Error).message}`);
          }
          try {
            const first = tape.firstBuyersOf(row.mint, 100);
            const f30 = first.slice(0, 30);
            if (f30.length) held30 = { held: f30.filter((b) => b.holding).length, of: f30.length };
            sizes = sizeBucketsOf(first.map((b) => b.sol));
            const created = tape.createdAtOf(row.mint) ?? row.createdAt;
            let fresh = 0;
            let known = 0;
            for (const b of f30) {
              const first = sideWallets.firstTxOf(b.wallet);
              if (first == null) continue;
              known++;
              if (created + b.afterMs - first < 24 * 3_600_000) fresh++;
            }
            if (known) chainAge = { fresh, known };
            fund = fundClusterOf(f30.map((b) => b.wallet), (w) => sideWallets.chainOf(w), tape.netTokensOf(row.mint).creator);
            if (first.length) background?.send({ t: "buyers", mint: row.mint, at: row.at, rows: first });
          } catch (error) {
            console.log(`[${config.id}] radar buyers not read: ${(error as Error).message}`);
          }
        }
        const extra = { ...info, held30, chainAge, sizes, stairs, caps, bumps, fund, solUsd: solUsd() };
        let sig: ReturnType<typeof radar.consider> = null;
        if (due20 && holdersEnabled()) {
          // The hard stops read holders and rights first (a few RPC calls, ~60 candidates a day); then the stage.
          const r = radar;
          const { net, creator } = tape.netTokensOf(row.mint);
          holderReport(row.mint, fetch, Date.now(), creator)
            .catch(() => null)
            .then((h) => {
              const hard: HardFacts | null = h
                ? { rights: h.rights ?? null, top10Share: h.top10Share, devShare: h.creatorShare, transferShare: h.wallets && h.supply ? transferShareOf(h.wallets, net, h.supply, creator) : null }
                : null;
              r.consider(row, { ...extra, hard });
            })
            .catch((error) => console.log(`[${config.id}] radar stage not read: ${(error as Error).message}`));
        } else sig = radar.consider(row, extra);
        // A new minute-5 candidate: its first 30 buyers' funders traced, at most 2k new wallets a day.
        if (sig && row.min === 5) {
          try {
            tape.watchTrades(row.mint);
            const f30 = tape.firstBuyersOf(row.mint, 30);
            const created = tape.createdAtOf(row.mint) ?? row.createdAt;
            background?.send({ t: "quality?", mint: row.mint, buyers: f30.map((b) => ({ wallet: b.wallet, at: created + b.afterMs })) });
            // Their funders' funders too, three hops back, and the dev's own chain, for the funder clusters at minute 20.
            const dev = tape.netTokensOf(row.mint).creator;
            sideWallets.enqueueHops([...f30.map((b) => b.wallet), ...(dev ? [dev] : [])], Number(process.env.ZOO_RADAR_FUNDERS_PER_DAY ?? 2_000), Number(process.env.ZOO_RADAR_HOPS_PER_DAY ?? 2_000));
          } catch {
            /* traced another time */
          }
        }
        try {
          if (radarV2 && v2History) void radarV2.considerWith(row as unknown as V2Row, info, v2History.history).catch((error: Error) => console.log(`[${config.id}] radar v2 not scored: ${error.message}`));
        } catch (error) {
          console.log(`[${config.id}] radar v2 not scored: ${(error as Error).message}`);
        }
      }), (mint, min, createdAt, now) => {
        // The callers who called it by the five-minute reading, and how many have a good record: kept for training, not scored.
        if (min !== 5) return null;
        const e = earlyCallsAt(mint, createdAt, now);
        return e ? { earlyCalls: markField(e) } : null;
      }, () => new Promise<void>((r) => setImmediate(r)))
      .catch((error) => console.log(`[${config.id}] marks not written: ${(error as Error).message}`))
      .finally(() => (marking = false));
  }, 10_000).unref();
}
// The long memory: what the X-Ray needs of every token for 90 days, after the tape forgets it. ZOO_HISTORY=off skips it.
const history = config.role === "north" && process.env.ZOO_HISTORY !== "off" ? new HistoryStore(join(config.dataDir, "history.db")) : null;
// The feed's creator totals are read on their own thread (the first build after a restart held north 34 s on them).
if (history && process.env.ZOO_TOTALS_WORKER !== "off") readTotalsOffThread(history, join(config.dataDir, "history.db"), (m) => console.log(`[${config.id}] ${m}`));
// Which launches linked which X account or Telegram, kept beside it for 90 days instead of the tape's two.
if (history) socials.attach(history.db);
// The runner radar: the models frozen on 21 Nov scored on every 5-minute reading; signals kept in radar.jsonl.
// The crowd signal (crowd.ts): at minute five, who the early buyers are by their own record. The wallet book is
// written by the background worker once a day; signals kept in crowd.jsonl, outcomes graded a day later.
const crowdBook = history && process.env.ZOO_WALLET_PNL !== "off" ? new CrowdBook(join(config.dataDir, "crowd-book.json")) : null;
const crowdSignals = crowdBook ? new CrowdSignals(join(config.dataDir, "crowd.jsonl")) : null;
if (crowdSignals) {
  setCrowd(crowdSignals, crowdBook);
  console.log(`[${config.id}] crowd: ${crowdSignals.load()} signals restored, ${crowdBook!.size} wallets in the book`);
  const peak = history!.db.prepare("SELECT cap_peak, cap_peak_at, graduated_at FROM tokens WHERE mint = ?");
  setInterval(() => {
    try {
      crowdSignals.grade((mint) => {
        const r = peak.get(mint) as { cap_peak: number | null; cap_peak_at: number | null; graduated_at: number | null } | undefined;
        return r ? { capPeak: r.cap_peak, capPeakAt: r.cap_peak_at, graduated: r.graduated_at != null } : null;
      });
    } catch (error) {
      console.log(`[${config.id}] crowd not graded: ${(error as Error).message}`);
    }
  }, 30 * 60_000).unref();
}
const radar = config.role === "north" && history ? new Radar(join(config.dataDir, "radar.jsonl"), history.db, undefined, (mint) => ({ cap: tape.capNow(mint), poolSol: tape.facts(mint, Date.now(), true)?.poolSol ?? null })) : null;
// The public ledger of every signal since the radar opened, parsed off the event loop from the same file.
if (radar) setLedger(new LedgerReader(join(config.dataDir, "radar.jsonl")));
/** The x-ray lines a webhook carries: a read that throws sends the signal without them rather than not at all. */
const safeCard = (mint: string) => {
  try {
    return signalCard(mint);
  } catch (error) {
    console.log(`[${config.id}] webhook card not read for ${mint}: ${(error as Error).message}`);
    return null;
  }
};
if (radar) {
  // Radar webhooks for holders: each signal POSTed, signed, to the URLs they registered (src/webhooks.ts).
  const hooks = new Webhooks(join(config.dataDir, "webhooks.json"), (w) => isHolder(w));
  setWebhooks(hooks);
  radar.onSignal = (s, kind) => void hooks.deliver(kind === "confirmed" ? "radar.confirmed" : "radar.candidate", signalPayload(s, solUsd(), safeCard(s.mint))).catch(() => 0);
  // Community takeovers off DexScreener's list (chain/cto.ts), told to hooks when our record says the dev sold out.
  if (history) {
    const devQ = history.db.prepare("SELECT symbol, created_at, dev_sold_pct, dev_dumped_at FROM tokens WHERE mint = ?");
    const cto = new CtoWatch(join(config.dataDir, "cto.jsonl"), (mint) => {
      const r = devQ.get(mint) as { symbol: string; created_at: number; dev_sold_pct: number | null; dev_dumped_at: number | null } | undefined;
      return r ? { symbol: r.symbol, createdAt: r.created_at, devSoldPct: r.dev_sold_pct, devExitAt: r.dev_dumped_at } : null;
    });
    console.log(`[${config.id}] cto: ${cto.load()} takeovers restored`);
    cto.onNew = (e) => {
      if (e.devGone) void hooks.deliver("token.cto", ctoPayload(e)).catch(() => 0);
    };
    setCto(cto);
    const poll = () => void cto.poll().catch((error) => console.log(`[${config.id}] cto not read: ${(error as Error).message}`));
    setTimeout(poll, 30_000).unref();
    setInterval(poll, 5 * 60_000).unref();
  }
  // Crowd signals are not delivered since 5 Dec (they lost forward, mostly a farm's relaunch series): still logged and graded.
  console.log(`[${config.id}] radar restored: ${radar.load()} signals, ${radar.restoreDay(join(config.dataDir, "radar-day.json"), join(config.dataDir, "chain-marks.jsonl"))} scored today`);
  // Confirmations given on a graduation alone, before the pool check, are taken back.
  console.log(`[${config.id}] radar restaged: ${radar.restage()} graduated-before-20 confirmations back to candidates`);
  let refreshing = false;
  setInterval(() => {
    if (refreshing) return;
    refreshing = true;
    let from = Date.now();
    void radar
      .refreshGently((mint) => {
        // Light: only the cap and the graduation are read here, not the crew walk (1.5 s a minute over every signal).
        const f = tape.facts(mint, Date.now(), true);
        if (!f) return null;
        return { cap: f.graduated ? tape.capNow(mint) : curveCap(f.curveSol), graduated: Boolean(f.graduated) };
      }, () => {
        noteWork("radar refresh", from);
        return new Promise<void>((r) => setImmediate(r)).then(() => void (from = Date.now()));
      })
      .catch((error) => console.log(`[${config.id}] radar not refreshed: ${(error as Error).message}`))
      .finally(() => (refreshing = false));
  }, 60_000).unref();
}
// Radar v2 on paper: the 20-minute graduation model, picks and their real entry cap in radar-v2.jsonl, shown nowhere.
const radarV2 = config.role === "north" && history
  ? new RadarV2(join(config.dataDir, "radar-v2.jsonl"), history.db, (mint) => {
      const f = tape.facts(mint);
      if (!f) return null;
      return f.graduated ? tape.capNow(mint) : curveCap(f.curveSol);
    })
  : null;
const v2History = radarV2 ? new V2HistoryReader(join(config.dataDir, "history.db")) : null;
const stopHistory = history ? startHistory(history, tape, { funderOf: (c) => lineage.funderOf(c), log: (m) => console.log(`[${config.id}] ${m}`) }) : null;
// The operator graph: launch wallets tied on chain across launches, built in the background worker from the long memory;
// this thread only reads it. Every trader's SOL in and out per coin gathers here and is written there; once a day the
// worker scores the wallets with the best realized SOL into the smart list. Both off with ZOO_OPGRAPH / ZOO_WALLET_PNL=off.
const opGraphOn = Boolean(history) && process.env.ZOO_OPGRAPH !== "off";
const walletPnlOn = Boolean(history) && process.env.ZOO_WALLET_PNL !== "off";
// Its own file (opgraph.db), read-only here; the old op_* tables in history.db are left as they are and no longer used.
const opGraph = history && opGraphOn ? new OperatorGraph(openOpGraphDb(join(config.dataDir, "opgraph.db"), { readOnly: true }), { src: history.db, readOnly: true }) : null;
const walletLedger = walletPnlOn ? new WalletLedger(null) : null;
const smart = walletLedger ? new SmartWallets(join(config.dataDir, "smart-wallets.json")) : null;
if (walletLedger) tape.onFill = (w, m, sol, isBuy, ts) => walletLedger.fill(w, m, sol, isBuy, ts);
// The radar's track record is built in the same worker, hourly, from the marks file and radar.jsonl.
// The radar's record survives a restart: the last one built is read back at once (the worker builds a new one a minute
// after start, and until then /v1/radar/record answered 503 and the radar page was empty after every deploy).
const radarRecordFile = join(config.dataDir, "radar-record.json");
let radarRecord: RadarRecord | null = (() => {
  try {
    return existsSync(radarRecordFile) ? (JSON.parse(readFileSync(radarRecordFile, "utf8")) as RadarRecord) : null;
  } catch {
    return null;
  }
})();
const background = history && (opGraphOn || walletPnlOn || radar)
  ? startBackground(
      {
        dbPath: join(config.dataDir, "history.db"),
        opgraph: opGraphOn,
        pnl: walletPnlOn,
        smartFile: join(config.dataDir, "smart-wallets.json"),
        ...(crowdBook ? { crowdFile: join(config.dataDir, "crowd-book.json") } : {}),
        ...(radar ? { record: { marksFile: join(config.dataDir, "chain-marks.jsonl"), radarFile: join(config.dataDir, "radar.jsonl") } } : {}),
      },
      {
        onMessage: (m) => {
          if (m.t === "record") {
            radarRecord = m.record;
            try {
              writeFileSync(`${radarRecordFile}.tmp`, JSON.stringify(m.record));
              renameSync(`${radarRecordFile}.tmp`, radarRecordFile);
            } catch (error) {
              console.log(`[${config.id}] radar record not saved: ${(error as Error).message}`);
            }
          }
          if (m.t === "quality" && radar) radar.setQuality(m.mint, m.q);
          if (m.t === "min20" && radar) console.log(`[${config.id}] radar backfill: ${radar.backfill(m.rows)} of ${m.rows.length} candidates confirmed at minute 20`);
        },
        ledger: walletLedger,
        smart,
        crowd: crowdBook,
        // Wallets paid by one wallet are one hand: only the best of them is listed. Exchanges and launchers pay everyone.
        clusterOf: (w) => {
          const f = sideWallets.funderOf(w) ?? lineage.funderOf(w) ?? null;
          return f && !exchangeOf(f) && !launcherOf(f) ? `funder:${f}` : null;
        },
        log: (m) => console.log(`[${config.id}] ${m}`),
      },
    )
  : null;
const stopPrintFeed = background && opGraphOn ? startPrintFeed(tape, background) : null;
// Cabals: wallets that work as one hand, rebuilt from the long memory every hour.
const cabals = history ? new CabalIndex(history.db) : null;
const mentions = history ? new Mentions(history.db) : null;
const stopCabals = cabals ? startCabals(cabals, { log: (m) => console.log(`[${config.id}] ${m}`), dbPath: join(config.dataDir, "history.db") }) : null;
// Who wallets are said to be: the operator's smart-money file next to the data, and Kolscan's KOLs.
let stopLabels: (() => void) | null = null;
if (config.role === "north") {
  const n = labels.loadFile(process.env.ZOO_LABELS_FILE ?? join(config.dataDir, "labels.json"));
  if (n) console.log(`[${config.id}] labels: ${n} wallets from the labels file`);
  stopLabels = labels.start((m) => console.log(`[${config.id}] ${m}`));
}
// The pinned coin: what it traded while the node was down is read before the stream starts again; never held on the tape,
// it is read whole from its launch in the background and handed over when done.
if (config.role === "north" && tape.isPinned(TOKEN_MINT)) {
  const pinLog = (m: string) => console.log(`[${config.id}] ${m}`);
  if (tape.has(TOKEN_MINT)) await Promise.race([catchUpPinned(TOKEN_MINT, tape, { log: pinLog }).catch(() => 0), new Promise((r) => setTimeout(r, 30_000))]);
  else void seedPinned(TOKEN_MINT, tape, { log: pinLog }).then((r) => pinLog(`pinned ${TOKEN_MINT}: ${JSON.stringify(r)}`), (e: unknown) => pinLog(`pinned ${TOKEN_MINT}: failed ${e instanceof Error ? e.message : String(e)}`));
}
// North reads the chain from the relay when it has one (a hosted gRPC endpoint gave a cloud container a tenth of pump.fun), else directly.
const chainLog = (m: string) => console.log(`[${config.id}] ${m}`);
const stopStream =
  config.role !== "north"
    ? null
    : process.env.ZOO_RELAY_URL && process.env.ZOO_RELAY_TOKEN
      ? startRelayFeed(tape, { url: process.env.ZOO_RELAY_URL, token: process.env.ZOO_RELAY_TOKEN, log: chainLog, posFile: join(config.dataDir, "relay-pos.json") })
      : process.env.SHYFT_GRPC_TOKEN
        ? await startPumpStream(tape, { url: process.env.SHYFT_GRPC_URL ?? "https://grpc.eu.shyft.to", token: process.env.SHYFT_GRPC_TOKEN, log: chainLog })
        : null;
// Calls are followed from the minute they are made, so the node that reads the chain starts on its own.
if (stopStream) startCallers();
// Pools opened straight on PumpSwap never cross the launchpad stream: the node that reads the chain reads the biggest of them by hand.
if (stopStream && config.role === "north") startPools((m) => console.log(`[${config.id}] ${m}`));

const visitorAgents = enclosure
  .snapshot()
  .filter((a) => a.species === "sentinel")
  .map((a) => a.name);

// The canyon hosts the guest wing: outside agents report to the beaver, and the next-day regrade scores them.
const guests =
  config.role === "canyon" && process.env.ZOO_GUESTS !== "off"
    ? await GuestHouse.open(enclosure, {
        max: Number(process.env.ZOO_GUESTS_MAX ?? 200),
        signalCooldownMs: Number(process.env.ZOO_GUEST_COOLDOWN_MS ?? 10 * 60_000),
      })
    : undefined;

// Guests with a webhook hear when their calls are graded.
if (guests) setInterval(() => void notifyGraded(enclosure, guests, config.briefAt).catch(() => {}), 10 * 60_000);
// The bot lives on the canyon, with the contests; every x-ray it shows is read from north.
const northUrl = config.peers.find((p) => p.id === "north.zoo")?.url;
const telegramHere = config.role === "canyon" && Boolean(process.env.TELEGRAM_BOT_TOKEN);
const stopTelegram = telegramHere
  ? startTelegram({
      token: process.env.TELEGRAM_BOT_TOKEN!,
      store: enclosure.store,
      northUrl,
      marshUrl: config.peers.find((p) => p.id === "marsh.zoo")?.url,
      log: (m) => console.log(`[${config.id}] ${m}`),
      data: { board: leaderboard(enclosure, config.briefAt) },
    })
  : null;

// The buy bot: $ZOOAGENCY buys posted to the holders' group by the zoo's own bot, on the canyon where the bot lives.
const buyChat = Number(process.env.ZOO_BUYBOT_CHAT ?? 0);
const stopBuyBot =
  config.role === "canyon" && process.env.TELEGRAM_BOT_TOKEN && buyChat && northUrl
    ? startBuyBot({
        token: process.env.TELEGRAM_BOT_TOKEN,
        chat: buyChat,
        thread: Number(process.env.ZOO_BUYBOT_THREAD ?? 0) || undefined,
        northUrl,
        store: enclosure.store,
        minSol: Number(process.env.ZOO_BUYBOT_MIN_SOL ?? 1),
        image: process.env.ZOO_BUYBOT_IMAGE || "https://zooaiagency.com/telegram/buybot.jpg",
        log: (m) => console.log(`[${config.id}] ${m}`),
      })
    : null;

// The swap fee loop: a tenth of the fees buys $ZOOAGENCY into the treasury, the rest is swept there as SOL. Key on this node only.
const feeSecret = process.env.ZOO_FEE_WALLET_KEY ?? "";
const feeTreasury = process.env.ZOO_FEE_TREASURY ?? "";
const stopBuyback =
  config.role === "canyon" && feeSecret && feeTreasury && process.env.SOLANA_RPC_URL
    ? startBuyback({ secret: feeSecret, treasury: feeTreasury, mint: process.env.ZOO_TOKEN_MINT || "2dZn4npTgAexBYquT3UqQXGiBdZf4F9tDTw419jEoS6B", rpc: process.env.SOLANA_RPC_URL, store: enclosure.store, buyShare: Number(process.env.ZOO_FEE_BUY_SHARE ?? 0.1), everyMs: Number(process.env.ZOO_FEE_SWEEP_HOURS ?? 6) * 3_600_000, log: (m) => console.log(`[${config.id}] ${m}`) })
    : null;
const feeHot = process.env.ZOO_FEE_WALLET_PUBKEY ?? null;

// The zoo watching itself: a silent stream, a node down or frozen, a page that errors or crawls, straight to the operators.
const PUBLIC_NODE = { north: "https://north.zooaiagency.com", marsh: "https://marsh.zooaiagency.com" };
/** An x-ray of the newest coin on the feed: the check people run most, on a coin the node has to read now. */
const liveXray = async (): Promise<string | null> => {
  const r = await fetch(`${PUBLIC_NODE.north}/v1/chain/feed`, { headers: { "user-agent": WATCHDOG_UA }, signal: AbortSignal.timeout(15_000) });
  const mint = r.ok ? ((await r.json()) as { new?: Array<{ mint?: string }> }).new?.[0]?.mint : undefined;
  return mint ? `${PUBLIC_NODE.north}/v1/check/${mint}` : null;
};
const alertChats = String(process.env.ZOO_ALERT_CHAT ?? "").split(",").map((s) => Number(s.trim())).filter((n) => Number.isFinite(n) && n !== 0);
const stopWatchdog =
  config.role === "canyon" && process.env.TELEGRAM_BOT_TOKEN && alertChats.length
    ? startWatchdog({
        token: process.env.TELEGRAM_BOT_TOKEN,
        chats: alertChats,
        northUrl,
        // The peers, and this node itself for its event loop (its /health carries its stalls).
        peers: [...config.peers.map((p) => ({ name: p.id, url: p.url })), { name: config.id, url: `http://127.0.0.1:${config.port}` }],
        // What people open, from outside through the proxy: the feed, an x-ray of a coin on it now, the lab, the site.
        probes: [
          { name: "Feed (north)", url: `${PUBLIC_NODE.north}/v1/chain/feed`, slowMs: 5_000 },
          { name: "Feed (marsh)", url: `${PUBLIC_NODE.marsh}/v1/chain/feed`, slowMs: 5_000 },
          { name: "X-ray (north)", url: liveXray, slowMs: 8_000 },
          { name: "Radar record", url: `${PUBLIC_NODE.north}/v1/radar/record`, slowMs: 8_000 },
          { name: "Lab calibration", url: `${PUBLIC_NODE.north}/v1/lab/calibration`, slowMs: 20_000 },
          { name: "Site", url: "https://zooaiagency.com/", slowMs: 8_000 },
          { name: "Site /lab", url: "https://zooaiagency.com/lab", slowMs: 8_000 },
        ],
        log: (m) => console.log(`[${config.id}] ${m}`),
      })
    : null;

// x402 sells the X-Ray per call on the node that reads the chain; only there is a report to sell.
const x402 = config.role === "north" ? await laneFromEnv(enclosure).catch((e: unknown) => (console.log(`[${config.id}] x402 off: ${(e as Error).message}`), null)) : null;
if (x402) for (const n of x402.networks) console.log(`[${config.id}] x402 on ${n.network}: pay to ${n.payTo}, fee payer ${n.feePayer}`);

const server = createNodeServer({
  enclosure,
  x402,
  adminToken: config.adminToken,
  corsOrigin: config.corsOrigin,
  meta: { role: config.role, ai: false, visitorAgents },
  passports: await PassportIndex.build(enclosure),
  guests,
  telegram: telegramHere,
  ...(config.role === "canyon" ? { stats: canyonStats(enclosure, config.briefAt, guests), board: leaderboard(enclosure, config.briefAt), oddsHistory: oddsRecord(enclosure, config.briefAt), weekly: agentOfWeek(enclosure, config.briefAt), contest: { briefAt: config.briefAt } } : {}),
  ...(config.role === "north" ? { watchlist: { perGuardian: 3, maxGuardians: 500, perHolder: 10 } } : {}),
  ...(history ? { history } : {}),
  ...(radar ? { radar, radarRecord: () => radarRecord } : {}),
  ...(cabals ? { cabals } : {}),
  ...(opGraph ? { opGraph } : {}),
  ...(smart ? { smart } : {}),
  ...(mentions ? { mentions } : {}),
  ...(config.role === "north" ? { sideWallets } : {}),
  buybacks: () => buybackView(enclosure.store, feeHot, feeTreasury || null, Number(process.env.ZOO_FEE_BUY_SHARE ?? 0.1)),
  visitor: {
    agents: visitorAgents,
    agentCooldownMs: Number(process.env.ZOO_VISITOR_AGENT_COOLDOWN_MS ?? 60_000),
    visitorCooldownMs: Number(process.env.ZOO_VISITOR_COOLDOWN_MS ?? 5 * 60_000),
    guardianCooldownMs: Number(process.env.ZOO_GUARDIAN_COOLDOWN_MS ?? 60_000),
  },
});

server.listen(config.port, () => {
  console.log(
    `[${config.id}] ${config.name} listening on :${config.port} - key ${config.identity.publicKey.slice(0, 12)}… - ` +
      `${config.peers.length} peer(s)`,
  );
});

enclosure.log.subscribe((entry) => {
  const e = entry.event;
  if (e.kind === "trace" && e.type === "agent.woke") return;
  console.log(`[${config.id}] #${entry.seq} ${e.from.agent} ${e.kind}:${e.type}`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    enclosure.stop();
    stopStream?.();
    if (config.role === "north") {
      try {
        saveTape();
      } catch {
        /* the last five-minute save stands */
      }
      try {
        stopHistory?.();
        stopCabals?.();
        stopPrintFeed?.();
        void background?.stop();
        // The last half minute of fills is written here, in one go: the node is on its way down.
        const rest = walletLedger?.drain();
        if (rest && history) new WalletLedger(history.db).writeRows(rest);
        stopLabels?.();
        stopBuyback?.();
        history?.close();
      } catch {
        /* at most the last few seconds of history are lost */
      }
    }
    stopTelegram?.();
    stopWatchdog?.();
    stopBuyBot?.();
    server.close(() => {
      db.close();
      process.exit(0);
    });
  });
}
