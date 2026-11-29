import { fundersEnabled, readFunder } from "./funders.ts";
import { exchangeOf, launcherOf } from "./exchanges.ts";
import { FUND } from "./fund-clusters.ts";
import type { KolLabel, Labels } from "./labels.ts";

/**
 * Side wallets. A KOL buys early from a fresh wallet, then buys with the known one and posts; the fresh wallet was
 * paid for by the known one. Every first-second and launch-block wallet is traced to the wallet that funded it, in
 * the background, one at a time; when that funder is a KOL on the list, the side wallet is marked as that KOL's.
 */

export interface SideWallet {
  funder: string | null;
  at: number;
  /** The wallet's first transaction (ms), when the trace read its history start. */
  first?: number;
}

const KEEP_MS = 14 * 24 * 3_600_000;
const QUEUE_MAX = 5_000;

export class SideWallets {
  private readonly funders = new Map<string, SideWallet>();
  private readonly queue: string[] = [];
  private readonly labels: Labels;
  private readonly f: typeof fetch;
  private stopped = false;
  private running = false;
  private gapMs = 500;
  /** Wallets whose funder's funder is wanted too: how many more hops to read past them. */
  private readonly hopsLeft = new Map<string, number>();
  /** How many traced wallets each funder paid: a hub past FUND.hubKids ends every chain. */
  private readonly kids = new Map<string, number>();
  private hopBudget = { day: "", n: 0 };

  constructor(labels: Labels, f: typeof fetch = fetch) {
    this.labels = labels;
    this.f = f;
  }

  /** Wallets to trace, newest first; known ones and the queue's own are skipped. */
  enqueue(wallets: string[]): void {
    if (!fundersEnabled()) return;
    for (const w of wallets) {
      if (this.funders.has(w) || this.queue.includes(w)) continue;
      this.queue.unshift(w);
    }
    if (this.queue.length > QUEUE_MAX) this.queue.length = QUEUE_MAX;
    void this.drain();
  }

  /** Lookups taken today (UTC) under a daily budget, for callers that must not spend the RPC plan. */
  private budget = { day: "", n: 0 };

  /**
   * Like enqueue, but at most `perDay` new wallets a UTC day (known and queued wallets cost nothing). Returns how many
   * were queued. The radar's first-30 buyers of each minute-5 candidate come in here.
   */
  enqueueBudgeted(wallets: string[], perDay = 2_000, now = Date.now()): number {
    if (!fundersEnabled()) return 0;
    const day = new Date(now).toISOString().slice(0, 10);
    if (this.budget.day !== day) this.budget = { day, n: 0 };
    const fresh: string[] = [];
    for (const w of wallets) {
      if (this.budget.n + fresh.length >= perDay) break;
      if (this.funders.has(w) || this.queue.includes(w) || fresh.includes(w)) continue;
      fresh.push(w);
    }
    this.budget.n += fresh.length;
    if (fresh.length) this.enqueue(fresh);
    return fresh.length;
  }

  /**
   * Like enqueueBudgeted, and each wallet's funder chain is read on up to `hops` steps back (funders of funders), the
   * extra hops under their own daily budget. For radar candidates' first buyers and their dev.
   */
  enqueueHops(wallets: string[], perDay = 2_000, hopsPerDay = 2_000, hops: number = FUND.hops, now = Date.now()): number {
    if (!fundersEnabled()) return 0;
    const day = new Date(now).toISOString().slice(0, 10);
    if (this.hopBudget.day !== day) this.hopBudget = { day, n: 0 };
    this.hopPerDay = hopsPerDay;
    for (const w of wallets) {
      this.hopsLeft.set(w, Math.max(this.hopsLeft.get(w) ?? 0, hops - 1));
      // Already traced: its funder goes on now.
      if (this.funders.has(w)) this.nextHop(w);
    }
    if (this.hopsLeft.size > 50_000) this.hopsLeft.delete(this.hopsLeft.keys().next().value!);
    return this.enqueueBudgeted(wallets, perDay, now);
  }

  private hopPerDay = 2_000;
  private nextHop(w: string): void {
    const left = this.hopsLeft.get(w);
    if (!left) return;
    this.hopsLeft.delete(w);
    const f = this.funders.get(w)?.funder;
    if (!f || this.stops(f)) return;
    this.hopsLeft.set(f, Math.max(this.hopsLeft.get(f) ?? 0, left - 1));
    if (this.funders.has(f)) return this.nextHop(f);
    if (this.queue.includes(f)) return;
    const day = new Date().toISOString().slice(0, 10);
    if (this.hopBudget.day !== day) this.hopBudget = { day, n: 0 };
    if (this.hopBudget.n >= this.hopPerDay) return;
    this.hopBudget.n++;
    this.enqueue([f]);
  }

  /** A wallet that ends a chain: an exchange, a launcher, or a hub that paid many traced wallets. */
  private stops(w: string): boolean {
    return Boolean(exchangeOf(w) || launcherOf(w)) || (this.kids.get(w) ?? 0) > FUND.hubKids;
  }

  private record(w: string, s: SideWallet): void {
    const had = this.funders.get(w)?.funder;
    this.funders.set(w, s);
    if (s.funder && s.funder !== had) this.kids.set(s.funder, (this.kids.get(s.funder) ?? 0) + 1);
    if (this.funders.size > 200_000) this.funders.delete(this.funders.keys().next().value!);
    if (this.kids.size > 200_000) this.kids.delete(this.kids.keys().next().value!);
  }

  /** The wallet's funders nearest first, up to `hops`, cut before an exchange, launcher or hub (and on a loop). */
  chainOf(wallet: string, hops: number = FUND.hops): string[] {
    const out: string[] = [];
    let w = wallet;
    for (let i = 0; i < hops; i++) {
      const f = this.funders.get(w)?.funder;
      if (!f || f === wallet || out.includes(f) || this.stops(f)) break;
      out.push(f);
      w = f;
    }
    return out;
  }

  private async drain(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      while (this.queue.length && !this.stopped) {
        const w = this.queue.shift()!;
        const r = await readFunder(w, this.f).catch(() => null);
        this.record(w, { funder: r?.funder ?? null, at: Date.now(), ...(r?.firstAt != null ? { first: r.firstAt } : {}) });
        this.nextHop(w);
        await new Promise((r) => setTimeout(r, this.gapMs));
      }
    } finally {
      this.running = false;
    }
  }

  start(gapMs = 500): () => void {
    this.gapMs = gapMs;
    this.stopped = false;
    void this.drain();
    return () => {
      this.stopped = true;
    };
  }

  /** The wallet's first transaction (ms), when traced; null otherwise. */
  firstTxOf(wallet: string): number | null {
    return this.funders.get(wallet)?.first ?? null;
  }

  /** Who funded the wallet: a wallet, null when none was found, undefined when not traced yet. */
  funderOf(wallet: string): string | null | undefined {
    return this.funders.get(wallet)?.funder;
  }

  /** The KOL whose known wallet paid for this one, if any. */
  kolOf(wallet: string): (KolLabel & { main: string }) | null {
    const funder = this.funders.get(wallet)?.funder;
    if (!funder) return null;
    const kol = this.labels.kol(funder);
    return kol ? { ...kol, main: funder } : null;
  }

  pending(): number {
    return this.queue.length;
  }

  snapshot(now = Date.now()): string {
    return JSON.stringify({ v: 1, funders: [...this.funders].filter(([, s]) => now - s.at < KEEP_MS) });
  }

  load(json: string, now = Date.now()): number {
    try {
      const saved = JSON.parse(json) as { v?: number; funders?: Array<[string, SideWallet]> };
      if (saved.v !== 1) return 0;
      for (const [w, s] of saved.funders ?? []) if (s && now - s.at < KEEP_MS) this.record(w, s);
      return this.funders.size;
    } catch {
      return 0;
    }
  }
}
