import type { DatabaseSync, StatementSync } from "node:sqlite";

/**
 * Sniper cohorts: first buyers of a radar candidate that sniped earlier launches together (role "early" in
 * history.db, 90 days). One wallet sniping a lot is a bot; the same five wallets landing together in launch after
 * launch is a crew, and how those launches ended is its record. Wallets sniping past COHORT.botSnipes launches snipe
 * everything and are left out: they co-occur with everyone. Read in the background worker; a label line only until
 * the 5-6 Dec regrade.
 */
export const COHORT = { botSnipes: 400, perWallet: 300, together: 3, minLaunches: 3, lineSize: 4 } as const;

export interface SniperCohort {
  /** Wallets in the cohort (sniped at least COHORT.minLaunches earlier launches with 2+ others of these buyers). */
  size: number;
  /** Earlier launches where COHORT.together or more of the cohort sniped together, and how they ended. */
  launches: number;
  dumped: number;
  graduated: number;
}

export class CohortReader {
  private early: StatementSync | null = null;
  private tok: StatementSync | null = null;
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
  }

  read(buyers: Array<{ wallet: string; at: number }>): SniperCohort | null {
    this.early ??= this.db.prepare(`SELECT w.snipes s, wt.token_id t FROM wallets w JOIN wallet_tokens wt ON wt.wallet_id = w.id WHERE w.wallet = ? AND wt.role = 1 AND wt.at < ? ORDER BY wt.token_id DESC LIMIT ${COHORT.perWallet}`);
    this.tok ??= this.db.prepare("SELECT dev_dumped_at d, pool_drained_at p, graduated_at g FROM tokens WHERE id = ?");
    const byToken = new Map<number, string[]>();
    for (const b of buyers) {
      const rows = this.early.all(b.wallet, b.at) as Array<{ s: number; t: number }>;
      if (!rows.length || Number(rows[0]!.s) > COHORT.botSnipes) continue;
      for (const r of rows) {
        const l = byToken.get(Number(r.t));
        if (l) l.push(b.wallet);
        else byToken.set(Number(r.t), [b.wallet]);
      }
    }
    const shared = [...byToken].filter(([, ws]) => ws.length >= COHORT.together);
    const per = new Map<string, number>();
    for (const [, ws] of shared) for (const w of ws) per.set(w, (per.get(w) ?? 0) + 1);
    const cohort = new Set([...per].filter(([, n]) => n >= COHORT.minLaunches).map(([w]) => w));
    if (cohort.size < COHORT.together) return null;
    let launches = 0, dumped = 0, graduated = 0;
    for (const [t, ws] of shared) {
      if (ws.filter((w) => cohort.has(w)).length < COHORT.together) continue;
      launches++;
      const r = this.tok.get(t) as { d: number | null; p: number | null; g: number | null } | undefined;
      if (r?.d != null || r?.p != null) dumped++;
      if (r?.g != null) graduated++;
    }
    return launches >= COHORT.minLaunches ? { size: cohort.size, launches, dumped, graduated } : null;
  }
}

export function cohortLine(c: SniperCohort | null | undefined): string | null {
  if (!c || c.size < COHORT.lineSize) return null;
  return `${c.size} of the first buyers sniped ${c.launches} earlier launches together; ${c.dumped} of those dumped, ${c.graduated} graduated`;
}
