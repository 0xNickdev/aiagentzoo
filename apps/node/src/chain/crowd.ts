import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";

/**
 * The crowd signal (3 Dec 2026): who the first buyers are, by their own record before the launch.
 *
 * A pump.fun launch alive at minute five (curve cap 40 SOL or more, not graduated) fires when, among its buyers in the
 * first five minutes with 0.1 SOL or more, at least three are experienced traders (10+ coins sold in our wallet ledger,
 * each bought with 0.05 SOL or more) and at least 60% of those experienced traders usually lose (fewer than a quarter
 * of their sold coins came back above cost). Those are active retail traders buying with their own money; a launch
 * whose seasoned early buyers mostly win is usually worked by snipers and farm wallets that sell into the crowd.
 *
 * Research (scripts/crowd): wallet records as of the start of the launch's day, outcomes from our own long memory,
 * trades replayed on CoinGecko minute candles (buy at minute six, the Lab's default exits, 1% fee each way, slippage).
 * Re-run on 3 Dec after stops began filling where the candle went (lab-api.ts fillBelow):
 *   30 Nov - 2 Dec, bought the minute it fires: 33 trades, +14.0% net, 61% won, both halves of the window positive
 *   (+14.9% and +12.2%), every launch traded the same: -12%. A minute later (entry 6): 31 trades, +11.7%.
 * Exit rules tuned on the first half did not hold on the second, so the Lab's default exits stay.
 * The first test (26 - 30 Nov, 179 trades, +9.3% net) booked stops at the stop price and its candles are gone, so it
 * is not counted any more.
 * Early buys by wallets with a profitable record predicted nothing (AUC ~0.5), so this is not copy trading.
 * Thresholds were set before any trade was replayed and are not tuned on trades.
 * Forward (5 Dec): 3-4 Dec, 29 trades, -24.3% net. In most firings 85-98% of the early buyers are the same few hundred
 * wallets buying relaunch series of famous-name tickers: a farm's volume, not retail (scripts/crowd/README.md). Kept
 * as a label on the record; not a buy signal.
 */
export const CROWD = {
  /** Wallet book: sold coins (bought with at least inSol) before a wallet counts, and the win rate under which it loses. */
  minSold: 10,
  inSol: 0.05,
  loserWinRate: 0.25,
  /** Early buyers: first buy within this long of the launch, with at least this much SOL in. */
  earlyMs: 5 * 60_000,
  minBuySol: 0.1,
  /** Firing: curve cap at minute five, experienced early buyers, and the losers' share of them. */
  minCapSol: 40,
  minExperienced: 3,
  minLoserShare: 0.6,
} as const;

/** Wallet kinds in the book: 1 experienced, 2 experienced and usually loses. */
export type Kind = 1 | 2;

export class CrowdBook {
  private kinds = new Map<string, Kind>();
  at: number | null = null;
  private readonly file: string | null;

  constructor(file: string | null = null) {
    this.file = file;
    this.reload();
  }

  get size(): number {
    return this.kinds.size;
  }

  kindOf(wallet: string): Kind | null {
    return this.kinds.get(wallet) ?? null;
  }

  /** Reads the file the worker wrote; a missing or broken file leaves the book as it was. */
  reload(): void {
    if (!this.file || !existsSync(this.file)) return;
    try {
      const j = JSON.parse(readFileSync(this.file, "utf8")) as { at: number; losers: string[]; others: string[] };
      const m = new Map<string, Kind>();
      for (const w of j.others) m.set(w, 1);
      for (const w of j.losers) m.set(w, 2);
      this.kinds = m;
      this.at = j.at;
    } catch {
      /* yesterday's book stays */
    }
  }

  /** For tests and the worker: sets the book from sold and win counts. */
  static fromCounts(rows: Iterable<{ wallet: string; sold: number; wins: number }>, at = Date.now()) {
    const losers: string[] = [];
    const others: string[] = [];
    for (const r of rows) {
      if (r.sold < CROWD.minSold) continue;
      (r.wins / r.sold < CROWD.loserWinRate ? losers : others).push(r.wallet);
    }
    return { at, losers, others };
  }

  /** The worker writes the book once a day, after scoring the smart wallets (same pass over the ledger). */
  static write(file: string, book: { at: number; losers: string[]; others: string[] }): void {
    writeFileSync(`${file}.tmp`, JSON.stringify(book));
    renameSync(`${file}.tmp`, file);
  }

  /** Test hook. */
  set(book: { at: number; losers: string[]; others: string[] }): void {
    const m = new Map<string, Kind>();
    for (const w of book.others) m.set(w, 1);
    for (const w of book.losers) m.set(w, 2);
    this.kinds = m;
    this.at = book.at;
  }
}

export interface CrowdRead {
  /** Early buyers (first five minutes, 0.1 SOL or more), how many the book knows as experienced, and how many of those usually lose. */
  early: number;
  experienced: number;
  losers: number;
  share: number | null;
}

export function crowdOf(buyers: Array<{ wallet: string; afterMs: number; sol: number }>, book: CrowdBook): CrowdRead {
  let early = 0;
  let experienced = 0;
  let losers = 0;
  for (const b of buyers) {
    if (b.afterMs > CROWD.earlyMs || !(b.sol >= CROWD.minBuySol)) continue;
    early++;
    const k = book.kindOf(b.wallet);
    if (!k) continue;
    experienced++;
    if (k === 2) losers++;
  }
  return { early, experienced, losers, share: experienced ? Math.round((losers / experienced) * 1000) / 1000 : null };
}

export function crowdFires(c: CrowdRead, cap5Sol: number | null, graduated: boolean): boolean {
  return !graduated && cap5Sol != null && cap5Sol >= CROWD.minCapSol && c.experienced >= CROWD.minExperienced && c.share != null && c.share >= CROWD.minLoserShare;
}

export interface CrowdSignal {
  mint: string;
  symbol: string;
  createdAt: number;
  /** When it fired (minute five) and the curve cap then, SOL. */
  at: number;
  capAtSignal: number;
  crowd: CrowdRead;
  /** Peak cap after the signal and the multiple, from the long memory a day later. */
  outcome?: { peakCap: number; peakX: number; graduated: boolean; checkedAt: number };
}

const DAY = 86_400_000;
const KEEP_MS = 7 * DAY;

/** The signals of the last week in memory, every one appended to a JSONL file (outcome lines update them). */
export class CrowdSignals {
  private list: CrowdSignal[] = [];
  private byMint = new Map<string, CrowdSignal>();
  private readonly file: string | null;
  onSignal: ((s: CrowdSignal) => void) | null = null;

  constructor(file: string | null) {
    this.file = file;
  }

  load(now = Date.now()): number {
    if (!this.file || !existsSync(this.file)) return 0;
    for (const line of readFileSync(this.file, "utf8").split("\n")) {
      if (!line) continue;
      try {
        const x = JSON.parse(line) as (CrowdSignal & { kind?: undefined }) | ({ kind: "outcome"; mint: string } & NonNullable<CrowdSignal["outcome"]>);
        if (x.kind === "outcome") {
          const s = this.byMint.get(x.mint);
          if (s) s.outcome = { peakCap: x.peakCap, peakX: x.peakX, graduated: x.graduated, checkedAt: x.checkedAt };
        } else if (now - x.at < KEEP_MS && !this.byMint.has(x.mint)) {
          this.list.unshift(x);
          this.byMint.set(x.mint, x);
        }
      } catch {
        /* a torn last line */
      }
    }
    return this.list.length;
  }

  private append(x: unknown): void {
    if (!this.file) return;
    try {
      appendFileSync(this.file, `${JSON.stringify(x)}\n`);
    } catch {
      /* kept in memory */
    }
  }

  has(mint: string): boolean {
    return this.byMint.has(mint);
  }

  add(s: CrowdSignal): boolean {
    if (this.byMint.has(s.mint)) return false;
    this.list.unshift(s);
    this.byMint.set(s.mint, s);
    this.append(s);
    this.onSignal?.(s);
    return true;
  }

  /** Newest first; `delay` holds back the newest (the public view). */
  signals(now = Date.now(), delay = 0): CrowdSignal[] {
    const cut = now - delay;
    while (this.list.length && now - this.list[this.list.length - 1]!.at > KEEP_MS) this.byMint.delete(this.list.pop()!.mint);
    return this.list.filter((s) => s.at <= cut);
  }

  /** Signals a day old get their outcome once: peak cap after the signal from the long memory. */
  grade(peakOf: (mint: string) => { capPeak: number | null; capPeakAt: number | null; graduated: boolean } | null, now = Date.now()): number {
    let n = 0;
    for (const s of this.list) {
      if (s.outcome || now - s.at < DAY) continue;
      const p = peakOf(s.mint);
      if (!p) continue;
      const after = p.capPeak != null && p.capPeakAt != null && p.capPeakAt > s.at ? p.capPeak : s.capAtSignal;
      s.outcome = { peakCap: Math.round(after * 10) / 10, peakX: Math.round((after / Math.max(s.capAtSignal, 1e-9)) * 100) / 100, graduated: p.graduated, checkedAt: now };
      this.append({ kind: "outcome", mint: s.mint, ...s.outcome });
      n++;
    }
    return n;
  }

  /** Graded signals of the week: how many, and how many doubled and tripled after the signal. */
  stats(now = Date.now()) {
    const g = this.signals(now).filter((s) => s.outcome);
    const share = (x: number) => (g.length ? Math.round((g.filter((s) => s.outcome!.peakX >= x).length / g.length) * 1000) / 10 : null);
    return { graded: g.length, x2Pct: share(2), x3Pct: share(3), graduatedPct: g.length ? Math.round((g.filter((s) => s.outcome!.graduated).length / g.length) * 1000) / 10 : null };
  }
}
