// Reads north's radar.jsonl into one row per coin that reached the minute-20 reading: what we knew then (labels,
// wallets, funders, cohorts, the shape of the buying) and what happened after (from the minute-20 cap).
//
// Outcome lines are a running peak since the signal. A confirmed coin restarts them at minute 20; a rejected one keeps
// its minute-five peak, so its peak after minute 20 is taken only when a later line set a new high. When the coin's
// best moment was before minute 20, its post-20 peak is unknown and counted as no new high (a conservative miss).
import { readFileSync } from "node:fs";

const num = (s) => (s == null ? null : Number(s));

export function load(path) {
  const by = new Map();
  const get = (m) => by.get(m) ?? (by.set(m, { mint: m, outs: [] }), by.get(m));
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line) continue;
    let d;
    try {
      d = JSON.parse(line);
    } catch {
      continue;
    }
    const r = get(d.mint);
    if (d.kind === "outcome") r.outs.push(d);
    else if (d.kind === "quality") r.q = d.q;
    else if (d.kind === "stage") r.stage = d;
    else if (!d.kind) r.cand = d;
  }
  const rows = [];
  for (const r of by.values()) {
    const st = r.stage;
    if (!st || !st.capAt20 || !r.cand) continue;
    const before = r.outs.filter((o) => o.checkedAt <= st.at);
    const after = r.outs.filter((o) => o.checkedAt > st.at);
    if (!after.length) continue;
    const last = after[after.length - 1];
    let peak20;
    if (st.stage === "confirmed") peak20 = last.peakCap;
    else {
      const pre = before.length ? before[before.length - 1].peakCap : r.cand.capAtSignal;
      peak20 = last.peakCap > pre ? last.peakCap : st.capAt20;
    }
    const firstHold = /(\d+) of the first (\d+) buyers still hold/.exec((st.organic?.lines ?? []).join("\n"));
    const noneHold = (st.organic?.lines ?? []).some((l) => l.startsWith("none of the first"));
    const ageH = (last.checkedAt - st.at) / 3_600_000;
    rows.push({
      mint: r.mint,
      symbol: r.cand.symbol,
      createdAt: r.cand.createdAt,
      at20: st.at,
      stage: st.stage,
      stops: (st.stops ?? []).map((s) => s.key ?? s),
      // Soft stops said on the label since 7 Dec.
      flags: (st.flags ?? []).map((s) => s.key ?? s),
      cap5: r.cand.capAt5 ?? r.cand.capAtSignal,
      cap20: st.capAt20,
      devSold: st.devSold,
      grad20: st.graduated,
      poolSol: st.poolSol ?? null,
      tag: st.organic?.tag ?? null,
      organicScore: st.organic?.score ?? null,
      firstHold: firstHold ? Number(firstHold[1]) / Number(firstHold[2]) : noneHold ? 0 : null,
      w: st.wallets ?? r.q ?? null,
      fund: st.fund ?? null,
      stairs: st.stairs ?? null,
      scores: r.cand.scores ?? {},
      at5: r.cand.at5 ?? null,
      reasons: r.cand.reasons ?? [],
      // after minute 20
      ageH,
      x20: peak20 / st.capAt20,
      cap1h: num(last.capAt1h),
      cap6h: num(last.capAt6h),
      cap24h: num(last.capAt24h),
      graduated: last.graduated,
    });
  }
  return rows.sort((a, b) => a.at20 - b.at20);
}
