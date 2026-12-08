import { checkToken } from "./check.ts";
import { liveOdds, oddsAbove } from "./live-odds.ts";
import { solUsd } from "./price.ts";
import { type CreatorRecord, tape } from "./pump.ts";
import { socials } from "./socials.ts";

/**
 * The live feed: pump.fun's new, soon and migrated boards with the known scams taken out (avoid never shown).
 * Building it is also what stamps a coin with the cap it first showed at, so the node builds it on its own clock
 * too, not only when a reader has the page open.
 */
export function feedBody(now = Date.now(), prefer?: (rec: CreatorRecord | null, wallet: string) => CreatorRecord | null) {
  const c = tape.feedCandidates(now);
  const stream = { live: tape.live(now), lastEventSecAgo: Math.round((now - tape.lastEventAt) / 1000) };
  const row = (mint: string) => {
    const t = tape.token(mint);
    if (!t) return null;
    // The creator's whole record from the long memory, as the x-ray reads it: a wallet that dumped 18 of 18 launches
    // since October can have only one or two in the last two days, and the feed must not call its new coin clean.
    const found = prefer && t.creator ? { ...t, creatorRecord: prefer(t.creatorRecord, t.creator) } : t;
    const check = checkToken(mint, found, { now, stream });
    if (check.verdict === "avoid" || check.verdict === "unknown") return null;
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
      verdict: check.verdict,
      score: check.score,
      reason: check.reasons[0] ?? null,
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
  const b = boards(c, row, (m) => tape.token(m)?.creator);
  return { stream, solUsd: solUsd(), new: b.new, soon: b.soon, migrated: b.migrated };
}

/** A feed row's odds: the run odds as minute five read them and the first line above the cap now. */
function oddsRow(mint: string, capSol: number | null, t: NonNullable<ReturnType<typeof tape.token>>, now: number) {
  const o = liveOdds(mint, now, t);
  if (!o) return null;
  return { run: o.run, next: oddsAbove(o, capSol, o.solUsd ?? null)[0] ?? null };
}

/**
 * The three boards from the tape's lists. A coin sits on one board only, the furthest along; a wallet launching run
 * after run shows once per board, its newest coin, with `more` saying how many of its other launches that board lists
 * (7 Dec: four $YO in a row from one wallet). At most 40 rows a board.
 */
export function boards<R extends object>(c: { fresh: string[]; soon: string[]; migrated: string[] }, row: (mint: string) => R | null, creatorOf: (mint: string) => string | undefined) {
  const migrated = new Set(c.migrated);
  const soon = c.soon.filter((m) => !migrated.has(m));
  const soonSet = new Set(soon);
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
  return { new: pick(c.fresh.filter((m) => !soonSet.has(m) && !migrated.has(m))), soon: pick(soon), migrated: pick(c.migrated) };
}
