import { checkToken } from "./check.ts";
import { exchangeOf } from "./exchanges.ts";
import { lineage } from "./lineage.ts";
import { fromHere, oddsOf, type Odds } from "./odds.ts";
import { solUsd } from "./price.ts";
import { tape } from "./pump.ts";
import { curveCap } from "./radar.ts";
import { socials } from "./socials.ts";

/** The odds' outside inputs, one reading for the check, the odds endpoint, webhooks and the bot's chain.facts alike. */
export function oddsOutsideOf(mint: string, _creator: string, funder: string | null) {
  return { social: socials.linksSocial(mint), funderExchange: exchangeOf(funder) != null, funderMany: funder ? lineage.devsOf(funder).size >= 3 : false };
}

export type LiveOdds = Odds & { solUsd?: number };

/**
 * A pump.fun launch's odds as they stand now, from what the tape holds: the minute-five odds (the record of what minute
 * five said), the odds from where the curve stands now between minutes 10 and 30, and once settled what the dev did.
 * Null when the tape does not hold the coin or it is too young to read. Local reads only: no RPC, milliseconds.
 */
export function liveOdds(mint: string, now = Date.now(), read?: { creator: string; facts: { creatorSold: number | null } } | null): LiveOdds | null {
  // The caller's own read of the token when it has one: reading it again recounts its facts.
  const t = read ?? tape.token(mint, now);
  if (!t) return null;
  const inputs = tape.oddsInputs(mint, oddsOutsideOf(mint, t.creator, lineage.funderOf(t.creator) ?? null), now);
  if (!inputs) return null;
  const odds = oddsOf(inputs.inputs, inputs.at, inputs);
  const curve = tape.curveNow(mint, now);
  const here = curve ? fromHere([odds.run, ...odds.ladder.map((l) => l.p)], curve) : null;
  if (here) odds.fromHere = here;
  const dumped = (t.facts.creatorSold ?? 0) >= 0.5;
  const usd = solUsd();
  return { ...(odds.devDumps !== null && (dumped || inputs.ageMin >= 60) ? { ...odds, devSettled: { dumped, ageMin: inputs.ageMin } } : odds), ...(usd !== null ? { solUsd: Math.round(usd * 100) / 100 } : {}) };
}

/** The feed board a coin sits on (feed.ts): migrated once graduated, soon from 30 SOL on the curve, new before that. */
export type Section = "new" | "soon" | "migrated";
export function sectionOf(f: { graduated: boolean; curveSol: number | null }): Section {
  return f.graduated ? "migrated" : (f.curveSol ?? 0) >= 30 ? "soon" : "new";
}

/** Its cap now in SOL, as the feed says it: the curve's level before graduation, the last trade after. */
export function capNowSol(mint: string, f: { graduated: boolean; curveSol: number | null }): number | null {
  const cap = f.graduated ? tape.capNow(mint) : curveCap(f.curveSol);
  return cap === null ? null : Math.round(cap * 10) / 10;
}

/**
 * Each odds line above the cap now, with the freshest read there is: from where the curve stands (minutes 10 to 30,
 * `read: "now"`), else what minute five said (`read: "5min"`, or `"early"` for a launch read before minute five). A
 * line it already passed is left out.
 */
export function oddsAbove(odds: Odds, capSol: number | null, usd: number | null) {
  const five = [{ capSol: 85, p: odds.run }, ...odds.ladder.map((l) => ({ capSol: l.capSol, p: l.p }))];
  const here = new Map((odds.fromHere?.lines ?? []).map((l) => [l.capSol, l]));
  const out: Array<{ capSol: number; capUsd: number | null; p: number; read: "now" | "5min" | "early" }> = [];
  for (const l of five) {
    if (capSol !== null && l.capSol <= capSol) continue;
    const h = here.get(l.capSol);
    if (h?.passed) continue;
    out.push({ capSol: l.capSol, capUsd: usd ? Math.round(l.capSol * usd) : null, p: h ? h.p : l.p, read: h ? "now" : odds.at });
  }
  return out;
}

/**
 * What a radar webhook carries beside the signal, the x-ray's main lines read from the tape at that moment: the board,
 * the verdict and its reasons, the odds and the facts a bot filters on. Null when the tape no longer holds the coin.
 */
export function signalCard(mint: string, now = Date.now()) {
  const t = tape.token(mint, now);
  if (!t) return null;
  const check = checkToken(mint, t, { now, stream: { live: tape.live(now), lastEventSecAgo: Math.round((now - tape.lastEventAt) / 1000) } });
  const f = check.facts;
  const odds = liveOdds(mint, now, t);
  const usd = solUsd();
  const cap = capNowSol(mint, t.facts);
  return {
    section: sectionOf(t.facts),
    ageMin: Math.round(((now - t.createdAt) / 60_000) * 10) / 10,
    verdict: check.verdict,
    score: check.score,
    reasons: check.reasons.slice(0, 5),
    codes: check.codes.slice(0, 5),
    odds: odds
      ? {
          at: odds.at,
          run: odds.run,
          vsAverage: odds.vsAverage,
          devDumps: odds.devDumps,
          above: oddsAbove(odds, cap, usd),
          ...(odds.fromHere ? { fromMinute: odds.fromHere.minute } : {}),
          fit: odds.fit,
        }
      : null,
    facts: f
      ? {
          buyers: f.buyers,
          buys: f.buys,
          sells: f.sells,
          curveSol: f.curveSol,
          poolSol: f.poolSol,
          graduated: f.graduated,
          devSoldPct: f.creatorSoldPct,
          bundlers: f.bundlers,
          bundlersHeldPct: f.bundlersHeldPct,
          earlyWallets: f.earlyWallets,
          earlyHeldPct: f.earlyHeldPct,
          top5BuyingPct: f.top5BuyingPct,
          serialSnipers: f.serialSnipers,
          churnPct: f.churnPct,
          bumps: f.bumps,
          artificialVolume: f.artificialVolume,
        }
      : null,
  };
}
