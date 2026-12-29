import { track } from "../stalls.ts";
import { checkToken } from "./check.ts";
import { liveOdds, oddsAbove } from "./live-odds.ts";
import { solUsd } from "./price.ts";
import { type CreatorRecord, tape } from "./pump.ts";
import { socials } from "./socials.ts";
import { splitReasons } from "../telegram.ts";

/**
 * The live feed: pump.fun's new, soon and migrated boards with the known scams taken out (avoid never shown).
 * Building it is also what stamps a coin with the cap it first showed at, so the node builds it on its own clock
 * too, not only when a reader has the page open.
 */
/**
 * What the last x-ray of a coin said, kept for half an hour. The x-ray reads more than the feed can (holders, rights,
 * the hand of its biggest buyers), so a coin the feed called caution can come back avoid: the feed then agrees with
 * the x-ray instead of showing the older, milder read. A later x-ray replaces it; only the worse of the two shows.
 */
const DEEP_KEPT_MS = 30 * 60_000;
const deepReads = new Map<string, { verdict: string; reason: string | null; flags: number; at: number }>();
export function noteDeepRead(mint: string, verdict: string, reasons: string[], now = Date.now()) {
  deepReads.delete(mint);
  deepReads.set(mint, { verdict, reason: leadReason(reasons), flags: worseThanUsual(reasons), at: now });
  if (deepReads.size > 2_000) for (const [m, r] of deepReads) if (now - r.at > DEEP_KEPT_MS || deepReads.size > 2_000) deepReads.delete(m); else break;
}
function worseThanUsual(reasons: string[]) {
  const s = splitReasons(reasons);
  return s.story.length + s.worse.length;
}
/** The row's one line: the coin's story or what is worse than usual first, as the x-ray's lede, else the first reason. */
function leadReason(reasons: string[]) {
  const s = splitReasons(reasons);
  return s.story[0] ?? s.worse[0] ?? reasons[0] ?? null;
}
function deepReadOf(mint: string, now: number) {
  const r = deepReads.get(mint);
  if (!r) return null;
  if (now - r.at > DEEP_KEPT_MS) {
    deepReads.delete(mint);
    return null;
  }
  return r;
}

/** The last build, shared: the 15 s stamping timer, /v1/chain/feed and the live stream all read one build at most 3 s old. */
let built: { at: number; withHistory: boolean; body: ReturnType<typeof buildFeed> } | null = null;
export const FEED_FRESH_MS = 3_000;

export function feedBody(now = Date.now(), prefer?: (rec: CreatorRecord | null, wallet: string, budget?: { left: number }) => CreatorRecord | null) {
  if (built && now >= built.at && now - built.at < FEED_FRESH_MS && (built.withHistory || !prefer)) return built.body;
  const body = track("feed build", () => buildFeed(now, prefer));
  built = { at: now, withHistory: Boolean(prefer), body };
  return body;
}

const ROW_KEPT_MS = 15_000;
const rows = new Map<string, { key: string; at: number; deepAt: number | undefined; withHistory: boolean; row: object | null }>();

function buildFeed(now: number, prefer?: (rec: CreatorRecord | null, wallet: string, budget?: { left: number }) => CreatorRecord | null) {
  const c = tape.feedCandidates(now);
  const b = boards(c, rowMaker(now, prefer), (m) => tape.creatorOf(m));
  if (rows.size > 3_000) for (const [m, k] of rows) if (now - k.at > ROW_KEPT_MS || rows.size > 3_000) rows.delete(m);
  return { stream: streamOf(now), solUsd: solUsd(), new: b.new, soon: b.soon, migrated: b.migrated };
}

const streamOf = (now: number) => ({ live: tape.live(now), lastEventSecAgo: Math.round((now - tape.lastEventAt) / 1000) });

/**
 * The stamping timer's build, in small steps: the rows the boards will show are built first, a few at a time with the
 * thread handed back between them, in the order the boards read them (so the same coins are stamped as shown), and
 * the build after reads them from the row cache. Built whole, it held north up to 4 s every 15 s (29 Dec).
 */
export async function warmFeed(breathe: () => Promise<void>, now = Date.now()): Promise<void> {
  if (built && now >= built.at && now - built.at < FEED_FRESH_MS) return;
  const row = rowMaker(now);
  let since = Date.now();
  for (const list of boardLists(tape.feedCandidates(now))) {
    const creators = new Set<string>();
    let n = 0;
    for (const m of list) {
      if (n >= 40) break;
      const creator = tape.creatorOf(m);
      if (creator && creators.has(creator)) continue;
      const r = track("feed warm", () => row(m));
      if (!r) continue;
      if (creator) creators.add(creator);
      n++;
      if (Date.now() - since >= 25) {
        await breathe();
        since = Date.now();
      }
    }
  }
}

function rowMaker(now: number, prefer?: (rec: CreatorRecord | null, wallet: string, budget?: { left: number }) => CreatorRecord | null) {
  const stream = streamOf(now);
  // At most 80 creators read from the long memory per build: right after a restart the cache is empty and reading every
  // row's at once held north 29 s; the rest are read on the next builds, three seconds apart.
  const budget = { left: 80 };
  const row = (mint: string) => {
    // A coin that has not traded since its row was built keeps the row for up to 15 s: building one (facts, check,
    // odds, the creator's long memory) for every coin on three boards every 3 s held north half a second at a time.
    const key = tape.changeKey(mint);
    const kept = rows.get(mint);
    if (kept && key !== null && kept.key === key && now >= kept.at && now - kept.at < ROW_KEPT_MS && kept.deepAt === deepReads.get(mint)?.at && (kept.withHistory || !prefer)) {
      let r = kept.row as ReturnType<typeof buildRow>;
      if (r && !r.image) {
        const image = socials.image(mint);
        if (image) kept.row = r = { ...r, image };
      }
      return r;
    }
    const r = buildRow(mint);
    // A row built after this build's long-memory reads ran out is not kept: the next build reads its creator.
    if (key !== null && budget.left > 0) rows.set(mint, { key, at: now, deepAt: deepReads.get(mint)?.at, withHistory: Boolean(prefer), row: r });
    return r;
  };
  const buildRow = (mint: string) => {
    const t = tape.token(mint);
    if (!t) return null;
    // The creator's whole record from the long memory, as the x-ray reads it: a wallet that dumped 18 of 18 launches
    // since October can have only one or two in the last two days, and the feed must not call its new coin clean.
    const found = prefer && t.creator ? { ...t, creatorRecord: prefer(t.creatorRecord, t.creator, budget) } : t;
    const check = checkToken(mint, found, { now, stream });
    if (check.verdict === "avoid" || check.verdict === "unknown") return null;
    const deep = deepReadOf(mint, now);
    if (deep?.verdict === "avoid") return null;
    const deeperCaution = deep?.verdict === "caution" && check.verdict === "pass";
    const f = t.facts;
    const image = socials.image(mint);
    // The coins on screen get their picture read now, not when the queue gets to them.
    if (!image) socials.fetchNow(mint, now);
    // pump.fun's curve: 30 SOL and 1.073B tokens virtual at the start, so the cap in SOL follows from the SOL in it.
    // After graduation the pool's depth no longer says the price (anyone can add liquidity): the last trade does.
    const cap = f.graduated ? tape.capNow(mint) : (30 + (f.curveSol ?? 0)) ** 2 / 32.19;
    const capSol = cap === null ? null : Math.round(cap * 10) / 10;
    const shown = tape.noteShown(mint, capSol, now);
    return {
      mint,
      symbol: t.symbol,
      name: t.name,
      createdAt: t.createdAt,
      ...(image ? { image } : {}),
      verdict: deeperCaution ? "caution" : check.verdict,
      score: check.score,
      reason: deeperCaution ? deep.reason : leadReason(check.reasons),
      // Reasons worse than what most coins with buyers carry (a dev who sold, a sniper ring, a sold launch bundle):
      // what tells two caution coins apart, said as a count beside the odds.
      flags: deeperCaution ? deep.flags : worseThanUsual(check.reasons),
      buyers: f.buyers,
      buys: f.buys,
      sells: f.sells,
      devSoldPct: f.creatorSold === null ? null : Math.round(f.creatorSold * 100),
      curveSol: f.curveSol,
      progress: f.graduated ? 1 : Math.min(1, Math.round(((f.curveSol ?? 0) / 85) * 100) / 100),
      capSol,
      // The cap it had when this feed first showed it, and when that was.
      shownCapSol: shown?.capSol ?? null,
      shownAt: shown?.at ?? null,
      poolSol: f.poolSol,
      graduated: f.graduated,
      // The next odds line above its cap, with the freshest read (live-odds.ts): what a trader on this board asks.
      odds: oddsRow(mint, capSol, t, now),
      // Coinbase-style label: the volume is wallets selling back what they bought, or bump bots (check.ts).
      artificialVolume: check.facts?.artificialVolume ?? null,
      // The creator's launches in the last 24 hours, this one included.
      launches24h: f.creatorLaunches24h,
    };
  };
  return row;
}

/**
 * A feed row's odds: the run odds as minute five read them, the first line above the cap now, and every line above it
 * (`lines`, for the feed's filter on one cap goal; a line the coin already passed is not in it).
 */
function oddsRow(mint: string, capSol: number | null, t: NonNullable<ReturnType<typeof tape.token>>, now: number) {
  const o = liveOdds(mint, now, t);
  if (!o) return null;
  const lines = oddsAbove(o, capSol, o.solUsd ?? null);
  return { run: o.run, next: lines[0] ?? null, lines };
}

/**
 * The three boards from the tape's lists. A coin sits on one board only, the furthest along; a wallet launching run
 * after run shows once per board, its newest coin, with `more` saying how many of its other launches that board lists
 * (7 Dec: four $YO in a row from one wallet). At most 40 rows a board.
 */
/** The candidates of the three boards, each coin on the furthest-along board only: new, soon, migrated. */
function boardLists(c: { fresh: string[]; soon: string[]; migrated: string[] }): [string[], string[], string[]] {
  const migrated = new Set(c.migrated);
  const soon = c.soon.filter((m) => !migrated.has(m));
  const soonSet = new Set(soon);
  return [c.fresh.filter((m) => !soonSet.has(m) && !migrated.has(m)), soon, c.migrated];
}

export function boards<R extends object>(c: { fresh: string[]; soon: string[]; migrated: string[] }, row: (mint: string) => R | null, creatorOf: (mint: string) => string | undefined) {
  const [fresh, soon, migrated] = boardLists(c);
  const pick = (list: string[]) => {
    const out: Array<R & { more?: number }> = [];
    const byCreator = new Map<string, R & { more?: number }>();
    for (const m of list) {
      const creator = creatorOf(m);
      const first = creator ? byCreator.get(creator) : undefined;
      if (first) {
        // Counted without reading it: a folded coin is not shown, so it is not stamped as shown either.
        first.more = (first.more ?? 0) + 1;
        continue;
      }
      if (out.length >= 40) continue;
      const r = row(m) as (R & { more?: number }) | null;
      if (!r) continue;
      if (creator) byCreator.set(creator, r);
      out.push(r);
    }
    return out;
  };
  return { new: pick(fresh), soon: pick(soon), migrated: pick(migrated) };
}
