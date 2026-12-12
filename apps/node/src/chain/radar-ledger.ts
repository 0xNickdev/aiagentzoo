import { Radar, type Signal } from "./radar.ts";

/**
 * The public ledger of every radar signal since the radar opened: one row each, losers and stopped coins included,
 * read back from radar.jsonl the way the live radar reads it (Radar.load, no week cut). Built off the event loop
 * (radar-ledger-worker.ts); rows an hour old or more only, the same hour the public page waits.
 */

/** The radar opened to the public on 27 Nov 2026, 20:00 UTC. */
export const LEDGER_FROM = Date.UTC(2026, 10, 27, 20);
export const LEDGER_DELAY_MS = 60 * 60_000;

export interface LedgerRow {
  mint: string;
  symbol: string;
  /** The minute-five reading, ms. */
  at: number;
  stage: "candidate" | "confirmed" | "rejected";
  tier: Signal["tier"];
  /** Cap at minute five, SOL. */
  c5: number;
  /** Confirmation time and cap at minute twenty, confirmed only. */
  cAt?: number;
  c20?: number;
  /** Highest cap after the signal (after confirmation for a confirmed one), and that over its cap. */
  peak: number | null;
  x: number | null;
  grad: boolean;
  /** Cap 24 h after, SOL, when it was written. */
  c24?: number | null;
  /** The hard stops that rejected it. */
  stops?: string[];
  organic?: string;
  /** Real entry, from 12 Dec 2026: the average cap a 0.5 SOL buy paid 30 s after confirmation, and best multiple from it. */
  e05?: number;
  ex?: number | null;
}

export interface WeekTotals {
  /** Monday 00:00 UTC of the week. */
  week: number;
  confirmed: number;
  x2: number;
  medianX: number | null;
  graduated: number;
  rejected: number;
  rejectedX2: number;
  /** Signals graded from a real entry, and how many ran 2x from it. */
  entryN: number;
  entryX2: number;
}

const r2 = (v: number) => Math.round(v * 100) / 100;

export function ledgerRow(s: Signal): LedgerRow {
  const stage = s.stage ?? "candidate";
  const o = s.outcome;
  const row: LedgerRow = {
    mint: s.mint,
    symbol: s.symbol,
    at: s.at,
    stage,
    tier: s.tier,
    c5: s.capAt5 ?? s.capAtSignal,
    peak: o ? o.peakCap : null,
    x: o ? o.peakX : null,
    grad: Boolean(o?.graduated),
  };
  if (stage === "confirmed") {
    row.cAt = s.confirmedAt;
    row.c20 = s.capAtSignal;
  }
  if (o && o.capAt24h !== undefined) row.c24 = o.capAt24h;
  if (s.stops?.length) row.stops = s.stops.map((x) => x.line);
  if (s.organic) row.organic = s.organic.tag;
  const paid = s.entry?.capPaid["0.5"];
  if (paid) {
    row.e05 = paid;
    row.ex = o?.peakAfterEntry !== undefined ? r2(o.peakAfterEntry / paid) : null;
  }
  return row;
}


/** Monday 00:00 UTC of the week holding t. */
export const weekOf = (t: number) => {
  const d = new Date(t);
  const day = (d.getUTCDay() + 6) % 7;
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day);
};

export function weekTotals(rows: LedgerRow[]): WeekTotals[] {
  const by = new Map<number, LedgerRow[]>();
  for (const r of rows) {
    const w = weekOf(r.cAt ?? r.at);
    let l = by.get(w);
    if (!l) by.set(w, (l = []));
    l.push(r);
  }
  return [...by]
    .sort((a, b) => b[0] - a[0])
    .map(([week, l]) => {
      const conf = l.filter((r) => r.stage === "confirmed" && r.x != null);
      const xs = conf.map((r) => r.x!).sort((a, b) => a - b);
      const rej = l.filter((r) => r.stage === "rejected" && r.x != null);
      const ent = conf.filter((r) => r.ex != null);
      return {
        week,
        confirmed: conf.length,
        x2: conf.filter((r) => r.x! >= 2).length,
        medianX: xs.length ? Math.round(xs[Math.floor(xs.length / 2)]! * 10) / 10 : null,
        graduated: conf.filter((r) => r.grad).length,
        rejected: rej.length,
        rejectedX2: rej.filter((r) => r.x! >= 2).length,
        entryN: ent.length,
        entryX2: ent.filter((r) => r.ex! >= 2).length,
      };
    });
}

/** The whole ledger from the signal file, newest first. */
export function buildLedger(file: string, now = Date.now()) {
  const radar = new Radar(file, null);
  radar.load(now, Infinity);
  const rows = radar
    .signals(now, 0, "early")
    .filter((s) => s.at >= LEDGER_FROM && now - (s.confirmedAt ?? s.at) >= LEDGER_DELAY_MS)
    .map(ledgerRow)
    .sort((a, b) => (b.cAt ?? b.at) - (a.cAt ?? a.at));
  return { builtAt: now, from: LEDGER_FROM, delayMin: LEDGER_DELAY_MS / 60_000, weeks: weekTotals(rows), rows };
}
export type Ledger = ReturnType<typeof buildLedger>;

