import { WATCHDOG_UA } from "../watchdog.ts";
import type { IncomingMessage, ServerResponse } from "node:http";
import { type GuardianSession, verifyGuardian } from "../guardian.ts";
import { fundersEnabled, traceFunders } from "../chain/funders.ts";
import { lineage, type LineageView } from "../chain/lineage.ts";
import { socials } from "../chain/socials.ts";
import { exchangeOf, launcherOf } from "../chain/exchanges.ts";
import { unclaimedCreatorFeesKept } from "../chain/creatorVault.ts";
import { holderReport, holdersEnabled, mintRights, poolSolOf, solanaRpc } from "../chain/holders.ts";
import { handWithin } from "../chain/hand.ts";
import { noteDeepRead } from "../chain/feed.ts";
import { checkToken, oddsRunNote, outsideCheck, poolCheck } from "../chain/check.ts";
import { pools } from "./pools.ts";
import { tagAll } from "../chain/tags.ts";
import { originOf } from "../chain/origin.ts";
import { capNowSol, liveOdds, oddsAbove } from "../chain/live-odds.ts";
import { solUsd } from "../chain/price.ts";
import { FREE_DEEP_PER_MIN, FREE_PER_MIN, HOLDER_DEEP_PER_MIN, HOLDER_PER_MIN, issueKey, keyFrom, walletOfKey } from "../chain/keys.ts";
import { HOLDER_MIN, isHolder, TOKEN_MINT } from "../holders.ts";
import { tape } from "../chain/pump.ts";
import { adoption } from "../chain/adopt.ts";
import { ROUTE, norm, fromPeer, clientIp, readJson, json } from "./http.ts";
import type { RouteContext } from "./context.ts";

/** A deep read (holders=1, x-ray) of a coin the stream never saw: origin, holders and rights together, at most. */
export const DEEP_OUTSIDE_MS = 8_500;

/** The odds' outside inputs: chain/live-odds.ts, kept importable from here for main.ts. */
export { oddsOutsideOf } from "../chain/live-odds.ts";

/** The pre-trade check and the X-Ray, its track record and holder keys. */
/** A kept record stops where the record stops: a green on it says nothing about what came after. */
export function recordNote(recordedAt: number, createdAt: number, why?: string | null): string {
  const day = new Date(recordedAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
  const h = Math.max(0, (recordedAt - createdAt) / 3_600_000);
  const after = h < 48 ? `${Math.max(1, Math.round(h))} h` : `${Math.round(h / 24)} days`;
  // Why it is not read live now, when the live read said (a pool against WBTC, no pool found): the reader asks "why old?".
  return `trades here stop at our record of ${day}, ${after} after launch: anything later is not in this check${why ? `. Not read live: ${why}` : ""}`;
}

/** A moment as the notes say it: day, month, hour and minute in UTC. */
const dayOf = (at: number) => `${new Date(at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "UTC" })} UTC`;

export async function checkRoutes(ctx: RouteContext, req: IncomingMessage, res: ServerResponse, url: URL, path: string): Promise<boolean> {
  const { enclosure, history, opGraph, x402, checkGate, holderGate, deepGate, holderDeepGate, keyGate, holding, preferHistory, kept, shills, withCabal, usage, eyes, h12, cache } = ctx;
  // The pre-trade check agents call before buying a pump.fun token: no model, answers in milliseconds.
  if (req.method === "GET" && path === "/v1/check/record") {
    if (tape.lastEventAt === 0) return json(res, 404, { error: "this node does not read the chain; use the north node" });
    if (!cache.checkRecord || Date.now() - cache.checkRecord.at > 10 * 60_000) cache.checkRecord = { at: Date.now(), body: tape.checkRecord() };
    res.setHeader("cache-control", "public, max-age=300");
    return json(res, 200, cache.checkRecord.body);
  }
  // A holder's key for the check: sign in with the wallet, get a key once. Only its hash is kept.
  if (req.method === "POST" && path === "/v1/check/key") {
    if (tape.lastEventAt === 0) return json(res, 404, { error: "this node does not read the chain; use the north node" });
    const body = (await readJson(req).catch(() => null)) as { guardian?: GuardianSession } | null;
    const signed = verifyGuardian(body?.guardian as GuardianSession);
    if (!signed.ok) return json(res, 401, { error: "sign in with your wallet first" });
    const wait = keyGate.take(signed.address);
    if (wait > 0) return json(res, 429, { error: "one new key a minute", retryAfterMs: wait });
    if (!(await isHolder(signed.address).catch(() => false))) {
      return json(res, 403, { error: `hold ${HOLDER_MIN.toLocaleString("en-US")} $ZOOAGENCY for a key; the free tier needs none`, min: HOLDER_MIN, mint: TOKEN_MINT });
    }
    const key = await issueKey(enclosure.store, signed.address);
    return json(res, 200, { key, wallet: signed.address, perMinute: HOLDER_PER_MIN, deepPerMinute: HOLDER_DEEP_PER_MIN, note: "shown once: keep it safe. A new key replaces this one." });
  }
  const checkOf = ROUTE.check.exec(path);
  const xrayOf = ROUTE.xray.exec(path);
  if (req.method === "GET" && (checkOf || xrayOf)) {
    const mint = norm((checkOf ?? xrayOf)![1]!);
    const tReq = Date.now();
    // Solana only since 2026-11-20: a 0x address never reaches here (goneRoutes answers it 410).
    const chain = "solana" as const;
    // A tape with nothing on it and nothing heard reads no chain; a restored one answers while its stream reconnects.
    if (tape.lastEventAt === 0 && tape.status().tracked === 0) return json(res, 404, { error: "this node does not read the chain; use the north node" });
    // A key lifts the limits while its wallet still holds; without one, everyone gets the free tier.
    const key = keyFrom(req.headers, url.searchParams);
    let wallet: string | null = null;
    if (key) {
      wallet = await walletOfKey(enclosure.store, key);
      if (!wallet) return json(res, 401, { error: "unknown or replaced key" });
    }
    // The bot on a sibling node asks for all its users at once: it gets the holder allowance.
    const peer = fromPeer(req);
    const holder = peer || (wallet ? await holding.holds(wallet) : false);
    // Behind the site's proxy every caller shares its address, so the free gate keys on the first forwarded hop.
    const caller = peer ? "peer" : holder ? `key:${wallet}` : clientIp(req);
    // The x-ray reads Solana for holders and funders, so it always counts as a deep read.
    const deep = Boolean(xrayOf) || url.searchParams.get("holders") === "1";
    const tier = holder
      ? { tier: "holder" as const, perMinute: HOLDER_PER_MIN, deepPerMinute: HOLDER_DEEP_PER_MIN }
      : { tier: "free" as const, perMinute: FREE_PER_MIN, deepPerMinute: FREE_DEEP_PER_MIN };
    const wait = (holder ? holderGate : checkGate).take(caller) || (deep ? (holder ? holderDeepGate : deepGate).take(caller) : 0);
    if (wait > 0) {
      res.setHeader("retry-after", String(Math.ceil(wait / 1000)));
      const what = deep ? `${tier.deepPerMinute} deep reads` : `${tier.perMinute} checks`;
      // Over the free limit, an agent can simply pay for this one call over x402 instead of waiting.
      const paidRoute = x402 ? x402.paymentRequired(x402.routes[deep ? "xray" : "check"]!, mint) : null;
      return json(res, 429, { error: `slow down: ${what} a minute on the ${tier.tier} tier`, retryAfterMs: wait, access: tier, ...(holder ? {} : { more: "https://zooaiagency.com/connect#api" }), ...(paidRoute ? { orPay: { x402: paidRoute.resource.url, price: paidRoute.accepts[0]!.amount, asset: "USDC", menu: paidRoute.resource.url.replace(/\/(xray|check)\/[^/]+$/, "") } } : {}) });
    }
    // Where the call came from, for the usage count only: the site and the extension say so in Origin, a key is a holder, the rest is the bare API.
    const from = String(req.headers.origin ?? req.headers.referer ?? "");
    const source = wallet ? "key" : from.startsWith("chrome-extension://") ? "extension" : /zooaiagency\.com|localhost/.test(from) ? "web" : "api";
    // The zoo's own watchdog (a live coin every two minutes) and the x-ray page's summary for crawlers: not users, not counted.
    if (req.headers["user-agent"] !== WATCHDOG_UA && req.headers["user-agent"] !== "zoo-page") void usage.bump(deep, caller, chain, source);
    // A person opening the x-ray: on the site, in the extension, with a holder's key, or through the bot (which passes on
    // a hash of the chat that asked). The bare API is not a person, a light check is not a look (the extension runs one
    // on every post it shows), and a page reading a coin for its own story says peek=1.
    const tgViewer = peer ? String(req.headers["x-zoo-viewer"] ?? "").slice(0, 32) : "";
    const looks = Boolean(xrayOf) && url.searchParams.get("peek") !== "1";
    const viewer = !looks ? null : tgViewer ? `tg|${tgViewer}` : source !== "api" && !peer ? `${source === "key" ? "key" : "ip"}|${h12(caller)}` : null;
    if (viewer) eyes.see(mint, viewer);
    const eyesNow = eyes.count(mint);
    const seen = eyesNow >= 2 ? { eyes: eyesNow } : {};
    const stream = { live: tape.connected && Date.now() - tape.lastEventAt < 60_000, lastEventSecAgo: Math.round((Date.now() - tape.lastEventAt) / 1000) };
    let found = tape.token(mint);
    // Older than the tape: the long memory has what it saw of the token, as it stood when last written.
    let past = !found && history ? history.report(mint) : null;
    // Not on the tape: read from the chain now and followed live from here on. What the long memory kept of its launch
    // (creator, launch time, first wallets, bundle) is handed over and kept: it is better than a rebuild.
    let memo: typeof past = null;
    let missedWhy: string | null = null;
    if (!found && adoption.current) {
      const s = await adoption.current.ensure(mint, deep ? 6_000 : 2_500, past ? { creator: past.creator, createdAt: past.createdAt, name: past.name, symbol: past.symbol } : undefined);
      if (s.state === "tracked") {
        found = tape.token(mint);
        if (found) [memo, past] = [past, null];
      } else if (past) {
        if (s.state === "missed") missedWhy = s.reason;
        // Still reading, or missed: the memory answers now, the live state follows on the next ask.
      } else if (s.state === "reading" || s.state === "busy") {
        const etaSec = s.state === "reading" ? s.etaSec : 30;
        res.setHeader("cache-control", "no-store");
        res.setHeader("retry-after", String(Math.min(30, Math.max(2, etaSec))));
        const note = s.state === "reading" ? `reading this coin from the chain, about ${etaSec} s` : "the chain reader is busy with other coins, try again in about 30 s";
        return json(res, 202, { mint, chain, reading: true, etaSec, note, stream, access: tier, ...seen });
      }
    }
    const birth = found ? tape.birthOf(mint) : null;
    const born = birth && (birth.adopted || birth.mintCreatedAt) ? { birth } : {};
    // Each slow part is timed into a Server-Timing header, so a slow x-ray says which read held it up.
    const t0 = Date.now();
    const stages: string[] = [`before;dur=${t0 - tReq}`];
    const mark = (name: string, since: number) => stages.push(`${name};dur=${Date.now() - since}`);
    const timed = <T>(name: string, p: Promise<T>): Promise<T> => {
      const s = Date.now();
      return p.finally(() => stages.push(`${name};dur=${Date.now() - s}`));
    };
    const within = <T>(p: Promise<T>, ms = 2_500) => Promise.race([p.catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), ms))]);
    const timing = () => res.setHeader("server-timing", [...stages, `total;dur=${Date.now() - t0}`].join(", "));
    // Who holds it now and who paid for the creator cost RPC calls: holders only on request, never longer than four seconds.
    const pool = deep && found && holdersEnabled() ? tape.poolOf(mint) : null;
    // The biggest buyers' money traced back: a hand spread over wallets and minutes. Launches the tape holds.
    const handP = deep && found ? timed("hand", handWithin(mint, tape.bigBuyersOf(mint), found.creator, 1_800)) : Promise.resolve(null);
    // The launch bundle's funders, started beside the other reads instead of after them.
    const launchBundle = found ? (memo && !found.bundle.length ? memo.bundle : found.bundle) : (past?.bundle ?? []);
    const bundleP = xrayOf && (found || past) && launchBundle.length >= 2 ? within(timed("bundle", traceFunders(mint, launchBundle.map((b) => b.wallet))), 1_800) : Promise.resolve(null);
    // Creator fees still waiting in pump.fun's two vaults: pump.fun and PumpSwap coins, on an x-ray only. The vaults
    // are the creator's, across all of their coins.
    const feeCreator = found?.creator || past?.creator || "";
    const pumpCoin = found ? tape.venueOf(mint) === "pump.fun" : past ? !history?.venueOf(mint) : false;
    const [holders, , poolSol, unclaimed] = await Promise.all([
      deep && (found || past) && holdersEnabled() ? within(timed("holders", holderReport(mint, fetch, Date.now(), found?.creator ?? past?.creator ?? null)), 2_000) : Promise.resolve(undefined),
      deep && found && found.creator && fundersEnabled() && !lineage.view(found.creator) ? within(timed("lineage", lineage.trace(found.creator)), 1_200) : Promise.resolve(null),
      // The pool's SOL as it is now, not as the last trade the tape saw left it.
      pool ? within(timed("pool", poolSolOf(pool)), 1_200) : Promise.resolve(null),
      deep && feeCreator && pumpCoin && holdersEnabled() ? within(timed("fees", unclaimedCreatorFeesKept(feeCreator, solanaRpc)), 1_500) : Promise.resolve(null),
    ]);
    if (poolSol !== null && poolSol !== undefined) {
      tape.notePoolSol(mint, poolSol);
      found = tape.token(mint);
    }
    const tSync = Date.now();
    let funding: LineageView | null | undefined;
    if (found && found.creator && fundersEnabled()) {
      funding = lineage.view(found.creator);
      if (!funding) lineage.enqueue(found.creator, true);
    }
    if (past) funding = (fundersEnabled() ? lineage.view(past.creator) : null) ?? (past.funder ? { creator: past.creator, funder: past.funder, funderIsHot: exchangeOf(past.funder) != null || launcherOf(past.funder) != null, funderLabel: exchangeOf(past.funder), funderService: launcherOf(past.funder), siblings: [], siblingsTraced: false, siblingLaunches48h: 0, siblingDumped48h: 0, tracedAt: past.recordedAt } : null);
    // Holders that could not be ranked (USDC has too many accounts) still leave the mint's rights to read.
    const rights = deep && (found || past) && !holders ? await within(timed("rights", mintRights(mint)), 800) : null;
    mark("lineage-view", tSync);
    const tSoc = Date.now();
    const linked = found || past ? socials.forMint(mint) : [];
    mark("socials", tSoc);
    const tGraph = Date.now();
    const graph = opGraph && (found || past) ? opGraph.summary((found ?? past)!.creator) : undefined;
    mark("graph", tGraph);
    // Adopted after its launch: the live read starts at adoption and never saw the dev sell. What the long memory
    // recorded at launch (how much of their bag the dev sold, and how) stands until the live read sees more.
    // Adopted on an earlier ask (or before a restart) the memory was not handed over this time: read it here.
    const launchMemo = found && found.facts.creatorSold === null && birth?.adopted ? (memo ?? history?.report(mint) ?? null) : null;
    if (found && launchMemo && launchMemo.facts.creatorSold != null) {
      found = { ...found, facts: { ...found.facts, creatorSold: launchMemo.facts.creatorSold, ...(launchMemo.facts.devSell && !found.facts.devSell ? { devSell: launchMemo.facts.devSell } : {}) } };
    }
    const tCheck = Date.now();
    const check = checkToken(mint, found ?? past, { stream, chain, ...(deep && (found || past) ? { holders: holders ?? null } : {}), ...(rights ? { rights } : {}), hand: await handP, ...(funding !== undefined ? { lineage: funding } : {}), socials: linked, ...(graph !== undefined ? { graph } : {}), ...(found ? { tool: tape.printOf(mint), toolShape: tape.shapeOf(mint), operator: tape.operatorOf(found.creator) } : {}) });
    mark("check", tCheck);
    const tOdds = Date.now();
    if (unclaimed && check.facts) check.facts.creatorFees = { ...(check.facts.creatorFees ?? { total: 0, curve: 0, pool: 0 }), unclaimed: { ...unclaimed, perCreator: true } };
    // The odds the first five minutes give, for pump.fun launches the tape still holds, and from where it stands now.
    if (found) {
      const odds = liveOdds(mint, Date.now(), found);
      if (odds) {
        // The same line the feed's row says: the first above its cap now, never one it already passed.
        check.odds = { ...odds, next: oddsAbove(odds, capNowSol(mint, found.facts), odds.solUsd ?? null)[0] ?? null };
        const runs = oddsRunNote(check.verdict, odds.vsAverage);
        if (runs) check.notes.unshift(runs);
      }
    }
    mark("odds", tOdds);
    // An older coin x-rayed: its last day of trades is kept from now on (from its adoption for one read from the chain),
    // and once there is enough, a volume farm is said: a label, never the verdict.
    if (found && deep && check.facts && check.facts.ageMin >= 360) {
      tape.watchRecent(mint);
      const v = tape.recentVolumeOf(mint);
      check.facts.recentVolume = v;
      if (v?.farm) {
        const h = Math.max(1, Math.round((v.to - v.from) / 3_600_000));
        check.notes.unshift(`volume farm: over the last ${h} h, ${v.roundTripWallets} wallets that buy and sell back about as much did ${Math.round(v.roundTripShare * 100)}% of the ${v.sol} SOL traded`);
      }
    }
    if (birth?.mintCreatedAt) check.notes.unshift(`coin created ${dayOf(birth.mintCreatedAt)}, pool opened ${dayOf(birth.poolOpenedAt)}`);
    if (birth?.adopted && birth.adoptedAt) {
      const l = check.facts?.launch;
      const before = l?.whole ? "every trade before that was read back from the chain" : l ? `its launch (the first ${l.minutes} min) and its last trades before that were read back from the chain` : "trades before that are the last ones read back from the chain";
      check.notes.unshift(`launched before we watched: read live since ${dayOf(birth.adoptedAt)}, ${before}`);
      // Adopted before its launch could be read: an x-ray asks for it once, and the next look has it. Until then the
      // verdict is said as still reading: the launch block and the first wallets can turn a clean card red.
      const reading = !l && adoption.current ? (deep ? adoption.current.readLaunchOf(mint) : adoption.current.launchPending(mint)) : false;
      if (reading) {
        check.notes.unshift("its launch is being read back from the chain: the verdict can change within a minute, when its first wallets and bundles are in");
        check.pending = ["launch"];
      }
    }
    // The feed shows what the x-ray found, not the milder read it made before holders and funders were in.
    if (deep && found && !check.pending?.length) noteDeepRead(mint, check.verdict, check.reasons);
    res.setHeader("cache-control", "no-store");
    const memory = past ? { fromHistory: true, historySince: history!.since(), recordedAt: past.recordedAt } : {};
    if (past) check.notes.unshift(recordNote(past.recordedAt, past.createdAt, missedWhy));
    const image = socials.image(mint);
    if (!image) socials.want(mint);
    // A pool opened straight on PumpSwap that the node read from its own transactions: no launch on record, the pool is the record.
    const listed = !found && !past ? (pools()?.ofMint(mint) ?? null) : null;
    if (listed?.read) {
      const r = listed.read;
      const mine = pools()!.view().pools.find((p) => p.pool === listed.row.pool)?.read ?? null;
      const poolView = { pool: listed.row.pool, volumeUsd: listed.row.volumeUsd, buyers: listed.row.buyers, sellers: listed.row.sellers, solIn: r.solIn, openedAt: r.openedAt, trades: r.trades, sample: r.sample, taken: r.taken, creatorPools: mine?.creatorPools ?? 1, creatorTaken: mine?.creatorTaken ?? 0 };
      const direct = poolCheck(mint, { symbol: listed.row.symbol, solIn: r.solIn, taken: r.taken, sample: r.sample, otherTaken: Math.max(0, poolView.creatorTaken - (r.taken ? 1 : 0)) }, { stream, chain });
      if (checkOf) return json(res, 200, { ...direct, outsideStream: true, createdAt: r.openedAt, pool: poolView, access: tier, ...seen });
      return json(res, 200, { mint, chain, symbol: listed.row.symbol, name: "", creator: r.creator, createdAt: r.openedAt, check: direct, early: [], creatorRecord: null, devHistory: null, funding: null, bundle: { wallets: [], funding: null }, socials: [], outsideStream: true, pool: poolView, access: tier, ...seen });
    }
    // Launched before the stream's window: read where it came from, who holds it now and its dev's kept record,
    // only for a full X-Ray (or ?holders=1), which has its own rate limit, so plain checks cost no RPC calls.
    if (!found && !past && deep && holdersEnabled()) {
      // One budget for the whole read, so a slow origin leaves the rest less time and the answer stays under 9 s.
      const deadline = Date.now() + DEEP_OUTSIDE_MS;
      const left = (most: number) => Math.max(300, Math.min(most, deadline - Date.now()));
      const origin = await within(originOf(mint), 6_000);
      if (origin) {
        const holdersNow = await within(holderReport(mint, fetch, Date.now(), origin.creator), left(2_500));
        const rightsNow = holdersNow ? null : await within(mintRights(mint), left(2_500));
        const kept = history?.wallet(origin.creator, 20) ?? null;
        const dev = kept ? { launches: kept.launches, dumped: kept.dumped } : null;
        const outside = outsideCheck(mint, { symbol: origin.symbol, createdAt: origin.createdAt, holders: holdersNow, rights: rightsNow, dev }, { stream, chain });
        let funded: LineageView | null = null;
        if (fundersEnabled()) {
          funded = lineage.view(origin.creator);
          if (!funded) lineage.enqueue(origin.creator, true);
        }
        if (checkOf) return json(res, 200, { ...outside, ...(image ? { image } : {}), outsideStream: true, createdAt: origin.createdAt, access: tier, ...seen });
        return json(res, 200, {
          mint,
          chain,
          symbol: origin.symbol ?? "",
          name: origin.name ?? "",
          creator: origin.creator,
          createdAt: origin.createdAt,
          check: outside,
          early: [],
          creatorRecord: null,
          devHistory: kept ? { launches: kept.launches, dumped: kept.dumped, tokens: kept.tokens.slice(0, 8) } : null,
          funding: funded,
          bundle: { wallets: [], funding: null },
          socials: [],
          outsideStream: true,
          access: tier, ...seen,
        });
      }
    }
    // The launch time beside the facts, so the dev's sell seconds read as clock times (the marsh compares them with posts).
    const launchedAt = found?.createdAt ?? past?.createdAt;
    if (checkOf) return json(res, 200, { ...check, ...(launchedAt ? { createdAt: launchedAt } : {}), ...(image ? { image } : {}), ...memory, ...born, access: tier, ...seen });
    if (past) {
      const bundle = await bundleP;
      timing();
      return json(res, 200, {
        mint,
        chain,
        symbol: past.symbol,
        name: past.name,
        creator: past.creator,
        createdAt: past.createdAt,
        check,
        early: withCabal(tagAll(past.early, kept)),
        creatorRecord: preferHistory(past.creatorRecord, past.creator),
        funding: funding ?? null,
        bundle: { wallets: withCabal(tagAll(past.bundle, kept)), funding: bundle },
        socials: linked,
        ticker: history ? history.ticker(past.symbol, mint) : null,
        ...memory,
        access: tier, ...seen,
      });
    }
    if (!found) {
      const where = "pump.fun, LaunchLab, Meteora, Raydium";
      return json(res, 404, { error: history ? `not a launch the stream saw (${where})` : `not a launch the stream saw in the last two days (${where})`, check });
    }
    // An adopted coin the long memory knew: its first wallets and launch bundle come from that record.
    const bundle = await bundleP;
    timing();
    const earlyTagged = withCabal(tagAll((memo ?? launchMemo) && !(tape.earlyOf(mint) ?? []).length ? (memo ?? launchMemo)!.early : (tape.earlyOf(mint) ?? []), kept));
    return json(res, 200, {
      mint,
      chain,
      symbol: found.symbol,
      name: found.name,
      creator: found.creator,
      createdAt: found.createdAt,
      check,
      early: earlyTagged,
      ...shills(mint, earlyTagged, found.createdAt, check),
      creatorRecord: preferHistory(found.creatorRecord, found.creator),
      funding: funding ?? null,
      bundle: { wallets: withCabal(tagAll(launchBundle, kept)), funding: bundle },
      ...(memo ? { memory: { recordedAt: memo.recordedAt, historySince: history!.since() } } : {}),
      socials: linked,
      ticker: history ? history.ticker(found.symbol, mint) : null,
      ...born,
      access: tier, ...seen,
    });
  }
  return false;
}
