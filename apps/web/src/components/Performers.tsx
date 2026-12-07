import { useEffect, useState } from "react";
import { NODE_URLS } from "../sim/live";
import { t } from "../i18n";
import { Panel } from "./site/Panel";

const NORTH = NODE_URLS.find((u) => u.includes("north")) ?? NODE_URLS[0] ?? "";

interface Row {
  mint: string;
  symbol: string;
  at: number;
  stage: "candidate" | "confirmed" | "rejected";
  capAt5: number;
  peakCap: number;
  peakX: number;
  graduated: boolean;
  capNow: number | null;
  drained?: boolean;
}
interface Body {
  hours: number;
  delayMin: number;
  minX: number;
  picks: number;
  ran: number;
  solUsd: number | null;
  rows: Row[];
}

/**
 * The radar's minute-five picks of the last day that ran 2x or more from where they were picked, with how many of all
 * picks did, so the best ones are never read as the whole record. From north's /v1/radar/performers, an hour late.
 */
export function Performers() {
  const [b, setB] = useState<Body | null>(null);
  useEffect(() => {
    let live = true;
    const load = () =>
      fetch(`${NORTH}/v1/radar/performers?hours=24&limit=12`)
        .then((r) => (r.ok ? (r.json() as Promise<Body>) : null))
        .then((x) => live && x && Array.isArray(x.rows) && setB(x))
        .catch(() => {});
    void load();
    const id = setInterval(load, 120_000);
    return () => {
      live = false;
      clearInterval(id);
    };
  }, []);
  if (!b || !b.picks) return null;
  const cap = (v: number) => {
    const u = b.solUsd ? v * b.solUsd : null;
    if (u == null) return `${v >= 100 ? Math.round(v).toLocaleString("en-US") : v.toFixed(1)} SOL`;
    return u >= 1e6 ? `$${(u / 1e6).toFixed(1)}M` : `$${(u / 1e3).toFixed(u >= 1e5 ? 0 : 1)}k`;
  };
  const times = (v: number) => `${v >= 10 ? Math.round(v) : v.toFixed(1)}x`;
  const ago = (ms: number) => {
    const m = Math.max(1, Math.round((Date.now() - ms) / 60_000));
    return m < 60 ? `${m}m` : `${Math.round(m / 60)}h`;
  };
  return (
    <Panel
      className="lg:col-span-12"
      title={t("Performers · last 24 h")}
      meta={t("{r} of {n} minute-5 picks ran {x}x or more from where they were picked · an hour late", { r: b.ran, n: b.picks, x: b.minX })}
    >
      {b.rows.length === 0 ? (
        <p className="py-2 text-[12.5px] text-faint">{t("None of today's picks has run {x}x yet.", { x: b.minX })}</p>
      ) : (
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
          {b.rows.map((r) => (
            <a key={r.mint} href={`/xray?mint=${r.mint}`} className="flex min-w-0 flex-col gap-2 rounded-[10px] border border-line bg-night-raised/40 p-3 hover:border-line-2">
              <div className="flex items-baseline gap-1.5">
                <span className="truncate text-[14px] font-medium tracking-[-0.02em] text-white">${r.symbol || r.mint.slice(0, 6)}</span>
                <span className="ml-auto shrink-0 text-[11px] text-faint tabular-nums">{ago(r.at)}</span>
              </div>
              <div className="text-[30px] font-semibold leading-none tracking-[-0.05em] text-white tabular-nums">{times(r.peakX)}</div>
              <div className="text-[11.5px] leading-[1.5] text-dim tabular-nums">
                {cap(r.capAt5)} → {cap(r.peakCap)}
                <br />
                {r.capNow == null ? t("now: left the tape") : r.drained ? t("now: pool drained") : t("now {c}", { c: cap(r.capNow) })}
                {r.graduated ? ` · ${t("graduated")}` : ""}
              </div>
              <div className="mt-auto text-[11px] text-faint">{r.stage === "confirmed" ? t("confirmed at minute 20") : r.stage === "rejected" ? t("rejected at minute 20") : t("early, not confirmed")}</div>
            </a>
          ))}
        </div>
      )}
    </Panel>
  );
}
