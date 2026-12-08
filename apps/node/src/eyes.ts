/**
 * How many people looked at a coin in the last hour: distinct viewers who opened its x-ray on the site, in the extension,
 * with a holder's key or through the Telegram bot. Viewers are kept as hashes only, in memory, for one hour.
 *
 * Never a padded count: the bare API is left out (one script is not a crowd), and a viewer who opened more than
 * SCANNER coins in the hour is a scanner, not a pair of eyes, so it is not counted anywhere.
 */
export const EYES_WINDOW_MS = 60 * 60_000;
const SCANNER = 60;
const MAX_COINS = 50_000;
const MAX_PER_COIN = 5_000;

export class Eyes {
  private byCoin = new Map<string, Map<string, number>>();
  private byViewer = new Map<string, Map<string, number>>();

  see(mint: string, viewer: string, now = Date.now()): void {
    let c = this.byCoin.get(mint);
    if (!c) {
      if (this.byCoin.size >= MAX_COINS) this.prune(now);
      if (this.byCoin.size >= MAX_COINS) return;
      this.byCoin.set(mint, (c = new Map()));
    }
    if (c.size < MAX_PER_COIN || c.has(viewer)) c.set(viewer, now);
    let v = this.byViewer.get(viewer);
    if (!v) this.byViewer.set(viewer, (v = new Map()));
    if (v.size <= SCANNER || v.has(mint)) v.set(mint, now);
  }

  /** Distinct viewers of this coin in the last hour, scanners left out. */
  count(mint: string, now = Date.now()): number {
    const c = this.byCoin.get(mint);
    if (!c) return 0;
    let n = 0;
    for (const [viewer, at] of c) {
      if (now - at > EYES_WINDOW_MS) { c.delete(viewer); continue; }
      if (!this.scanner(viewer, now)) n += 1;
    }
    if (!c.size) this.byCoin.delete(mint);
    return n;
  }

  /** The most looked-at coins right now, for a "most checked" sort. */
  top(limit = 20, now = Date.now()): Array<{ mint: string; eyes: number }> {
    const out: Array<{ mint: string; eyes: number }> = [];
    for (const mint of [...this.byCoin.keys()]) {
      const eyes = this.count(mint, now);
      if (eyes >= 2) out.push({ mint, eyes });
    }
    return out.sort((a, b) => b.eyes - a.eyes).slice(0, limit);
  }

  private scanner(viewer: string, now: number): boolean {
    const v = this.byViewer.get(viewer);
    if (!v) return false;
    if (v.size <= SCANNER) return false;
    for (const [m, at] of v) if (now - at > EYES_WINDOW_MS) v.delete(m);
    return v.size > SCANNER;
  }

  prune(now = Date.now()): void {
    for (const [mint, c] of this.byCoin) {
      for (const [w, at] of c) if (now - at > EYES_WINDOW_MS) c.delete(w);
      if (!c.size) this.byCoin.delete(mint);
    }
    for (const [w, v] of this.byViewer) {
      for (const [m, at] of v) if (now - at > EYES_WINDOW_MS) v.delete(m);
      if (!v.size) this.byViewer.delete(w);
    }
  }
}
