import { appendFileSync, existsSync, readFileSync } from "node:fs";

/**
 * Community takeovers (Hog's ask, 7 Dec): the dev sold out and others paid to keep the coin going. Two ways we see it:
 * DexScreener approved a community-takeover order, or a token profile was paid after the dev had sold out (the dev does
 * not pay for a profile of a coin it left; FOLD: dev sold 100% at minute 9, profile paid about a day later).
 * A label, never a verdict: a takeover can still die, and a dev can fake one from a side wallet.
 */
export const CTO_DEV_SOLD = 90;

export interface CtoInput {
  /** The dev's sold share of what it bought, 0..100, or null when not read. */
  devSoldPct: number | null;
  /** When the dev's main sale landed (ms), or null. */
  devExitAt: number | null;
  /** DexScreener: an approved community-takeover order. */
  takeover?: boolean;
  /** DexScreener: when the first approved token profile was paid (ms). */
  paidAt?: number | null;
  /** When the takeover was claimed on DexScreener's list (ms). */
  claimedAt?: number | null;
}
export interface Cto {
  kind: "approved" | "paid-after-exit";
  devSoldPct: number | null;
  devExitAt: number | null;
  /** When the community stepped in: the claim, or the profile payment. */
  at: number | null;
  line: string;
}

const ago = (ms: number) => {
  const h = ms / 3_600_000;
  return h < 1 ? `${Math.max(1, Math.round(ms / 60_000))} min` : h < 48 ? `${Math.round(h)} h` : `${Math.round(h / 24)} days`;
};

export function ctoOf(x: CtoInput): Cto | null {
  const devGone = x.devSoldPct != null && x.devSoldPct >= CTO_DEV_SOLD;
  const sold = devGone ? `dev sold ${Math.round(x.devSoldPct!)}%` : null;
  if (x.takeover || x.claimedAt) {
    const at = x.claimedAt ?? null;
    const after = devGone && x.devExitAt && at && at > x.devExitAt ? `, ${ago(at - x.devExitAt)} after the ${sold}` : devGone ? `; ${sold}` : "";
    return { kind: "approved", devSoldPct: x.devSoldPct, devExitAt: x.devExitAt, at, line: `community takeover approved on DexScreener${after}` };
  }
  if (devGone && x.devExitAt && x.paidAt && x.paidAt > x.devExitAt) {
    return { kind: "paid-after-exit", devSoldPct: x.devSoldPct, devExitAt: x.devExitAt, at: x.paidAt, line: `${sold}, then the DexScreener profile was paid ${ago(x.paidAt - x.devExitAt)} later: someone else is carrying it` };
  }
  return null;
}

/** One coin off DexScreener's takeover list, with what our memory says about its dev. */
export interface CtoEntry {
  mint: string;
  symbol: string | null;
  claimedAt: number | null;
  seenAt: number;
  devSoldPct: number | null;
  devExitAt: number | null;
  createdAt: number | null;
  line: string;
  /** The dev had sold 90%+ by our record: the takeover Hog asked to be told about. */
  devGone: boolean;
}

type Dev = (mint: string) => { symbol: string | null; createdAt: number | null; devSoldPct: number | null; devExitAt: number | null } | null;

/**
 * Reads DexScreener's latest community takeovers every few minutes, keeps the Solana ones in cto.jsonl, and calls
 * `onNew` for each one first seen. The first read after a start only fills the list: nothing old goes out as news.
 */
export class CtoWatch {
  private entries: CtoEntry[] = [];
  private seen = new Set<string>();
  private primed = false;
  onNew?: (e: CtoEntry) => void;
  private file: string;
  private dev: Dev;
  private fetchFn: typeof fetch;
  constructor(file: string, dev: Dev, fetchFn: typeof fetch = fetch) {
    this.file = file;
    this.dev = dev;
    this.fetchFn = fetchFn;
  }

  load(): number {
    if (!existsSync(this.file)) return 0;
    for (const l of readFileSync(this.file, "utf8").split("\n")) {
      if (!l) continue;
      try {
        const e = JSON.parse(l) as CtoEntry;
        if (!this.seen.has(e.mint)) {
          this.seen.add(e.mint);
          this.entries.push(e);
        }
      } catch {
        /* a torn line */
      }
    }
    if (this.entries.length) this.primed = true;
    return this.entries.length;
  }

  list(limit = 100): CtoEntry[] {
    return [...this.entries].sort((a, b) => (b.claimedAt ?? b.seenAt) - (a.claimedAt ?? a.seenAt)).slice(0, limit);
  }

  async poll(now = Date.now()): Promise<number> {
    const r = await this.fetchFn("https://api.dexscreener.com/community-takeovers/latest/v1", { signal: AbortSignal.timeout(10_000) });
    if (!r.ok) throw new Error(`dexscreener ${r.status}`);
    const rows = (await r.json()) as Array<{ chainId?: string; tokenAddress?: string; claimDate?: string }>;
    let n = 0;
    const fresh: CtoEntry[] = [];
    for (const row of Array.isArray(rows) ? rows : []) {
      if (row.chainId !== "solana" || !row.tokenAddress || this.seen.has(row.tokenAddress)) continue;
      const claimedAt = row.claimDate ? Date.parse(row.claimDate) || null : null;
      const d = this.dev(row.tokenAddress);
      const devSoldPct = d?.devSoldPct ?? null;
      const devExitAt = d?.devExitAt ?? null;
      const c = ctoOf({ devSoldPct, devExitAt, claimedAt, takeover: true })!;
      const e: CtoEntry = { mint: row.tokenAddress, symbol: d?.symbol ?? null, claimedAt, seenAt: now, devSoldPct, devExitAt, createdAt: d?.createdAt ?? null, line: c.line, devGone: devSoldPct != null && devSoldPct >= CTO_DEV_SOLD };
      this.seen.add(e.mint);
      this.entries.push(e);
      appendFileSync(this.file, JSON.stringify(e) + "\n");
      fresh.push(e);
      n++;
    }
    if (this.entries.length > 5_000) this.entries = this.list(4_000);
    if (this.primed) for (const e of fresh) this.onNew?.(e);
    this.primed = true;
    return n;
  }
}
