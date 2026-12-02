import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";

/**
 * The odds' own track record (asked for by a holder, 1 Dec): every pump.fun launch's odds at minute five are kept, and
 * a day later each rung of the ladder is graded against what the cap did after minute five. The tally is bucketed by
 * what the odds said, so anyone can see whether "10-20%" really meant one in seven. Kept small: the pending calls (two
 * days of launches) and the counters, in one file.
 */

/** The rungs, in SOL: the run line and the ladder's three. */
export const RUNGS = [85, 300, 700, 1400] as const;
/** Buckets of what the odds said: [0, 0.5%), [0.5%, 1%) ... [50%, 100%]. */
export const EDGES = [0, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.35, 0.5, 1.0001] as const;
/** Graded once a day has passed: most runs that happen at all happen by then, and the tape still holds the coin. */
export const GRADE_AFTER_MS = 24 * 3_600_000;

interface Pending {
  at: number;
  /** The odds per rung, in RUNGS order. */
  p: number[];
}
type Bin = { n: number; sumP: number; hits: number };

export interface OddsRecordSummary {
  since: number | null;
  graded: number;
  rungs: Array<{ capSol: number; bins: Array<{ from: number; to: number; n: number; predicted: number; actual: number }> }>;
}

export class OddsRecord {
  private pending = new Map<string, Pending>();
  private bins: Bin[][] = RUNGS.map(() => EDGES.slice(1).map(() => ({ n: 0, sumP: 0, hits: 0 })));
  private graded = 0;
  private since: number | null = null;
  private readonly file: string | null;

  constructor(file: string | null = null) {
    this.file = file;
    if (file && existsSync(file)) {
      try {
        const j = JSON.parse(readFileSync(file, "utf8")) as { pending?: Array<[string, Pending]>; bins?: Bin[][]; graded?: number; since?: number | null };
        for (const [m, v] of j.pending ?? []) this.pending.set(m, v);
        if (j.bins?.length === RUNGS.length) this.bins = j.bins;
        this.graded = j.graded ?? 0;
        this.since = j.since ?? null;
      } catch {
        /* a broken file starts the record afresh */
      }
    }
  }

  has(mint: string): boolean {
    return this.pending.has(mint);
  }

  /** A launch's odds at minute five: the run odds and the ladder's, in RUNGS order. */
  log(mint: string, at: number, p: number[]): void {
    if (this.pending.has(mint) || p.length !== RUNGS.length) return;
    this.pending.set(mint, { at, p: p.map((x) => Math.round(x * 10_000) / 10_000) });
    this.since ??= at;
  }

  /**
   * Grades every call older than a day: `peakOf` gives the coin's highest cap (SOL) and when, or null when the tape no
   * longer holds it (then the call is dropped, not counted either way). Returns how many were graded.
   */
  grade(now: number, peakOf: (mint: string) => { peak: number; at: number } | null): number {
    let n = 0;
    for (const [mint, c] of this.pending) {
      if (now - c.at < GRADE_AFTER_MS) continue;
      this.pending.delete(mint);
      const pk = peakOf(mint);
      if (!pk) continue;
      // A peak made before minute five is not a run the odds were about.
      const after = pk.at > c.at ? pk.peak : 0;
      RUNGS.forEach((cap, r) => {
        const p = c.p[r]!;
        const b = this.bins[r]![binOf(p)]!;
        b.n++;
        b.sumP += p;
        if (after >= cap) b.hits++;
      });
      this.graded++;
      n++;
    }
    return n;
  }

  summary(): OddsRecordSummary {
    return {
      since: this.since,
      graded: this.graded,
      rungs: RUNGS.map((capSol, r) => ({
        capSol,
        bins: this.bins[r]!.map((b, i) => ({ from: EDGES[i]!, to: Math.min(1, EDGES[i + 1]!), n: b.n, predicted: b.n ? Math.round((b.sumP / b.n) * 10_000) / 10_000 : 0, actual: b.n ? Math.round((b.hits / b.n) * 10_000) / 10_000 : 0 })),
      })),
    };
  }

  save(): void {
    if (!this.file) return;
    writeFileSync(`${this.file}.tmp`, JSON.stringify({ pending: [...this.pending], bins: this.bins, graded: this.graded, since: this.since }));
    renameSync(`${this.file}.tmp`, this.file);
  }
}

export function binOf(p: number): number {
  for (let i = 1; i < EDGES.length; i++) if (p < EDGES[i]!) return i - 1;
  return EDGES.length - 2;
}

/** The node's one record, set by main on north; routes read it. */
let shared: OddsRecord | null = null;
export const setOddsRecord = (r: OddsRecord | null) => {
  shared = r;
};
export const oddsRecord = () => shared;
