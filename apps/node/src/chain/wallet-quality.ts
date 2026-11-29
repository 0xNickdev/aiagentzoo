import type { DatabaseSync, StatementSync } from "node:sqlite";
import type { SniperCohort } from "./sniper-cohort.ts";

/**
 * How seasoned the first buyers of a radar candidate are, from our own history.db only (no RPC): when we first saw
 * each wallet (wallets.first_seen, 90 days deep), how many coins it traded before this buy (wallet_pnl rows that began
 * earlier, counted up to 200) and whether those trades left it up or down in SOL. Run in the background worker.
 *
 * Thresholds (owner's call 28 Nov, to be tested at the 5-6 Dec regrade; the 28 Nov research saw no signal in
 * "fresh" but only had our first-seen, not wallet age):
 *   fresh    = 2 or fewer prior coins and first seen by us under a day before the buy (or never seen before)
 *   seasoned = 50+ prior coins, or 20+ prior coins and first seen 7+ days before, and not bot-like
 *   bot-like = more than 30 coins in the 24 h before the buy, or 200+ prior coins (the cap) with a median hold under
 *              10 minutes. Added 28 Nov after $Zhaki (a bot staircase that rugged): 27 of its first 30 read as
 *              "seasoned" with 150-400 coins a day and 1-2 minute holds. Across 43.9k first-30 wallet reads of 1.6k
 *              candidates (24-28 Nov) coins per 24 h were p50 0 / p90 11 / p99 69 and 3.3% were bot-like; only 0.1%
 *              were seasoned and not bot-like, so "seasoned" was almost always a bot.
 */
export const QUALITY = { freshMaxPrior: 2, freshMaxAgeMs: 24 * 3_600_000, seasonedPrior: 50, seasonedPriorAged: 20, seasonedAgeMs: 7 * 24 * 3_600_000, priorCap: 200, botPerDay: 30, botHoldMs: 10 * 60_000 } as const;

/** Bot-like from a wallet's prior coins: how many in the last 24 h, how many in all (capped) and the median hold. */
export function isBotLike(day: number, prior: number, medianHoldMs: number | null): boolean {
  return day > QUALITY.botPerDay || (prior >= QUALITY.priorCap && medianHoldMs != null && medianHoldMs < QUALITY.botHoldMs);
}

export interface WalletQuality {
  /** Wallets read (the first 30 buyers, creator left out). */
  of: number;
  fresh: number;
  seasoned: number;
  /** Bot-like wallets (see isBotLike), never counted as seasoned; and their median coins in the 24 h before. Older lines lack them. */
  bot?: number;
  botDay?: number;
  /** Wallets we had never seen before this coin. */
  unseen: number;
  /** Median prior coins traded, capped at 200. */
  medianPrior: number;
  /** Wallets with prior trades whose realized SOL is up / down. */
  pnlUp: number;
  pnlDown: number;
  /** Median days since we first saw the wallet (seen wallets only), or null. */
  medianAgeDays: number | null;
  /** First buyers that sniped earlier launches together (sniper-cohort.ts), added 29 Nov. */
  cohort?: SniperCohort | null;
}

const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
};

export class QualityReader {
  private seen: StatementSync | null = null;
  private prior: StatementSync | null = null;
  private day: StatementSync | null = null;
  private pnlOk = true;
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
  }

  read(buyers: Array<{ wallet: string; at: number }>): WalletQuality {
    this.seen ??= this.db.prepare("select first_seen f from wallets where wallet=?");
    if (this.pnlOk && !this.prior) {
      try {
        this.prior = this.db.prepare("select count(*) n, coalesce(sum(sol_out - sol_in), 0) net from (select sol_in, sol_out from wallet_pnl where wallet=? and first_ts<? limit ?)");
        this.day = this.db.prepare("select first_ts f, last_ts l from wallet_pnl where wallet=? and first_ts<? limit ?");
      } catch {
        this.pnlOk = false; // no ledger on this node
      }
    }
    let bot = 0;
    const botDays: number[] = [];
    let fresh = 0, seasoned = 0, unseen = 0, pnlUp = 0, pnlDown = 0;
    const priors: number[] = [];
    const ages: number[] = [];
    for (const b of buyers) {
      const f = (this.seen.get(b.wallet) as { f: number } | undefined)?.f;
      const age = f == null || f >= b.at ? null : b.at - f;
      if (age == null) unseen++;
      else ages.push(age / 86_400_000);
      let n = 0;
      if (this.prior) {
        const r = this.prior.get(b.wallet, b.at, QUALITY.priorCap) as { n: number; net: number };
        n = Number(r.n);
        if (n) (r.net > 0 ? pnlUp++ : r.net < 0 ? pnlDown++ : 0);
      }
      priors.push(n);
      let isBot = false;
      if (this.day && n) {
        const rows = this.day.all(b.wallet, b.at, 400) as Array<{ f: number; l: number }>;
        const day = rows.filter((r) => r.f >= b.at - 86_400_000).length;
        isBot = isBotLike(day, n, median(rows.map((r) => r.l - r.f)));
        if (isBot) {
          bot++;
          botDays.push(day);
        }
      }
      if (n <= QUALITY.freshMaxPrior && (age == null || age < QUALITY.freshMaxAgeMs)) fresh++;
      else if (isBot) bot += 0; // bot-like, never seasoned
      else if (n >= QUALITY.seasonedPrior || (n >= QUALITY.seasonedPriorAged && age != null && age >= QUALITY.seasonedAgeMs)) seasoned++;
    }
    const ma = median(ages);
    return { of: buyers.length, fresh, seasoned, bot, botDay: median(botDays) ?? 0, unseen, medianPrior: median(priors) ?? 0, pnlUp, pnlDown, medianAgeDays: ma == null ? null : Math.round(ma * 10) / 10 };
  }
}
