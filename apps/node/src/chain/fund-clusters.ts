/**
 * Funder chains of a radar candidate's first buyers, up to three hops back (buyer <- f1 <- f2 <- f3). Buyers whose
 * chains meet at one wallet are one hand: a farm splits SOL through a hop or two so the first-hop funders all differ.
 * Exchanges, launchers and hubs (a wallet that paid more than FUND.hubKids traced wallets) end a chain: they pay
 * everyone. The dev's own chain is read the same way; buyers that meet the dev's chain were paid from the dev's side.
 *
 * A label and a record line only (29 Nov), regraded with the rest at the 5-6 Dec regrade before it scores anything.
 */

export const FUND = { hops: 3, hubKids: 50, groupMin: 2, lineShare: 0.2, lineMin: 4 } as const;

export interface FundCluster {
  /** Buyers read and how many had at least one traced funder. */
  of: number;
  traced: number;
  /** The biggest group of buyers whose chains meet, and the hop it met at (1 = same direct funder). */
  largest: number;
  largestHop: number;
  /** Groups of two or more, and buyers inside any of them. */
  groups: number;
  clustered: number;
  /** Buyers whose chain meets the dev's own chain (the dev or one of its funders paid them). */
  devLinked: number;
}

/**
 * `chainOf(w)` gives the wallet's funders nearest first (already cut at exchanges, launchers and hubs). Two buyers
 * join when one's chain holds a wallet the other's holds, or holds the other buyer itself.
 */
export function fundClusterOf(buyers: string[], chainOf: (w: string) => string[], creator?: string | null): FundCluster {
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r)!;
    let y = x;
    while (parent.get(y) !== r) {
      const n = parent.get(y)!;
      parent.set(y, r);
      y = n;
    }
    return r;
  };
  const uniq = [...new Set(buyers)].filter((b) => b && b !== creator);
  for (const b of uniq) parent.set(b, b);
  // Each ancestor wallet: the first buyer that reached it and at which hop.
  const seen = new Map<string, { buyer: string; hop: number }>();
  const hopOf = new Map<string, number>();
  let traced = 0;
  const chains = new Map<string, string[]>();
  for (const b of uniq) {
    const c = chainOf(b).slice(0, FUND.hops);
    chains.set(b, c);
    if (c.length) traced++;
  }
  const join = (a: string, b: string, hop: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra === rb) {
      hopOf.set(ra, Math.min(hopOf.get(ra) ?? hop, hop));
      return;
    }
    parent.set(rb, ra);
    hopOf.set(ra, Math.min(hopOf.get(ra) ?? 99, hopOf.get(rb) ?? 99, hop));
  };
  const members = new Set(uniq);
  for (const b of uniq) {
    const c = chains.get(b)!;
    c.forEach((anc, i) => {
      const hop = i + 1;
      // Another first buyer paid this one.
      if (members.has(anc)) join(anc, b, hop);
      const s = seen.get(anc);
      if (s) join(s.buyer, b, Math.max(s.hop, hop));
      else seen.set(anc, { buyer: b, hop });
    });
  }
  const size = new Map<string, number>();
  for (const b of uniq) size.set(find(b), (size.get(find(b)) ?? 0) + 1);
  let largest = 0;
  let largestHop = 0;
  let groups = 0;
  let clustered = 0;
  for (const [r, n] of size) {
    if (n < FUND.groupMin) continue;
    groups++;
    clustered += n;
    if (n > largest) {
      largest = n;
      largestHop = hopOf.get(r) ?? 0;
    }
  }
  let devLinked = 0;
  if (creator) {
    const dev = new Set([creator, ...chainOf(creator).slice(0, FUND.hops)]);
    for (const b of uniq) if (chains.get(b)!.some((a) => dev.has(a))) devLinked++;
  }
  return { of: uniq.length, traced, largest, largestHop, groups, clustered, devLinked };
}

/** The label's line, or null when the chains show no group worth naming. */
export function fundClusterLine(f: FundCluster | null | undefined): string | null {
  if (!f || f.traced < 10) return null;
  const parts: string[] = [];
  if (f.largest >= FUND.lineMin && f.largest / f.of >= FUND.lineShare) {
    parts.push(`${f.largest} of the first ${f.of} buyers were paid from one wallet${f.largestHop > 1 ? ` ${f.largestHop} hops back` : ""}`);
  }
  if (f.devLinked >= 2) parts.push(`${f.devLinked} were paid from the dev's side`);
  return parts.length ? parts.join("; ") : null;
}
