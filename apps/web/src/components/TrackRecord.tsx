import { useEffect, useState } from "react";
import { NODE_URLS } from "../sim/live";
import { t } from "../i18n";
import { Panel } from "./site/Panel";

const NORTH = NODE_URLS.find((u) => u.includes("north")) ?? NODE_URLS[0] ?? "";

export interface RecordRow {
  mint: string;
  symbol: string;
  at: number;
  capAtSignal: number;
  peakCap: number;
  multiple: number;
  graduated: boolean;
  tier: "strong" | "watch" | "rule";
  live: boolean;
  capAt5?: number;
}
interface Rates {
  n: number;
  graduated: number;
  x2: number;
  x5: number;
  x10: number;
  medianX: number | null;
}
export interface RadarRecord {
  builtAt: number;
  frozenAt: number;
  gradedAfterHours: number;
  top: RecordRow[];
  picks: Rates & { strong: number; watch: number };
  base: Rates;
  /** Every coin on its curve at minute twenty, and those of them that passed the minute-20 rule (absent on an older node). */
  alive20?: Rates;
  rule20?: Rates;
  /** Picks confirmed at minute twenty, from confirmation to peak (absent on an older node). */
  confirmed?: Rates & { perDay: number | null; top: RecordRow[] };
}

/** The public track record from north, read once; it is rebuilt there every hour. */
export function useRadarRecord(): RadarRecord | null {
  const [rec, setRec] = useState<RadarRecord | null>(null);
  useEffect(() => {
    let live = true;
    fetch(`${NORTH}/v1/radar/record`)
      .then((r) => (r.ok ? (r.json() as Promise<RadarRecord>) : null))
      .then((b) => {
        if (!live || !b || !Array.isArray(b.top)) return;
        trSolUsd = (b as { solUsd?: number | null }).solUsd ?? trSolUsd;
        setRec(b);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  return rec;
}

let trSolUsd: number | null = null;
const sol = (v: number) => {
  const u = trSolUsd ? v * trSolUsd : null;
  if (u == null) return `${v >= 100 ? Math.round(v).toLocaleString("en-US") : v.toFixed(1)} SOL`;
  return u >= 1e6 ? `$${(u / 1e6).toFixed(1)}M` : `$${(u / 1e3).toFixed(u >= 1e5 ? 0 : 1)}k`;
};
const times = (v: number) => `${v >= 10 ? Math.round(v) : v.toFixed(1)}x`;
const day = (ms: number) => new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const pct = (k: number, n: number) => {
  if (!n) return "0%";
  const v = (100 * k) / n;
  return `${v >= 10 ? Math.round(v) : v.toFixed(1)}%`;
};

const Grad = () => <span className="inline-block rounded-[4px] border border-white px-[5px] text-[10.5px] leading-4 text-white">{t("graduated")}</span>;

function Big({ r, from = "from signal to peak" }: { r: RecordRow; from?: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-3 rounded-[10px] border border-line bg-night-raised/40 p-3.5">
      <div className="flex items-baseline gap-2">
        <a href={`/xray?mint=${r.mint}`} className="truncate text-[16px] font-medium tracking-[-0.02em] text-white hover:underline">
          ${r.symbol || r.mint.slice(0, 6)}
        </a>
        {r.graduated && <Grad />}
        <span className="ml-auto shrink-0 text-[12px] text-faint tabular-nums">{day(r.at)}</span>
      </div>
      <div>
        <div className="text-[40px] font-semibold leading-none tracking-[-0.05em] text-white tabular-nums sm:text-[48px]">{times(r.multiple)}</div>
        <div className="mt-1.5 text-[12px] text-dim">{t(from)}</div>
      </div>
      <div className="flex items-center gap-2 text-[12.5px]">
        <span className="min-w-0 truncate text-fg-2 tabular-nums">
          {sol(r.capAtSignal)} → {sol(r.peakCap)}
        </span>
        <a href={`/xray?mint=${r.mint}`} className="ml-auto shrink-0 text-dim hover:text-white">
          {t("X-Ray ↗")}
        </a>
      </div>
    </div>
  );
}

/** The best runners since the freeze, from signal to peak, and the plain numbers over every graded pick. */
export function TrackRecord({ rec }: { rec: RadarRecord | null }) {
  if (!rec) return null;
  const p = rec.picks;
  const b = rec.base;
  const big = rec.top.slice(0, 6);
  const rest = rec.top.slice(6);
  return (
    <details className="group rounded-[12px] border border-line bg-night-surface lg:col-span-12">
      <summary className="flex cursor-pointer list-none flex-wrap items-baseline gap-x-3 gap-y-1 px-4 py-3.5 [&::-webkit-details-marker]:hidden">
        <span className="text-[14px] font-medium tracking-[-0.02em] text-white">{t("The model's blind test since {d}", { d: day(rec.frozenAt) })}</span>
        <span className="text-[12px] text-dim">{t("every minute-5 candidate, not the signals you get · graded at {h} h", { h: rec.gradedAfterHours })}</span>
        <span className="ml-auto text-[12px] text-dim group-open:hidden">{t("Show")}</span>
        <span className="ml-auto hidden text-[12px] text-dim group-open:inline">{t("Hide")}</span>
      </summary>
      <div className="border-t border-line p-4">
      <p className="mb-3 max-w-[100ch] text-[12.5px] leading-[1.6] text-dim">{t("The frozen model scores every fresh pump.fun coin at minute five. These are all its candidates, before the minute-20 confirmation, so most of them never became a signal. Coins washed by a few wallets at minute five are left out.")}</p>
      {p.n > 0 && (
        <p className="mb-3 max-w-[100ch] text-[13px] leading-[1.6] text-fg-2">
          {t("{n} graded picks: {g} graduated, {x2} reached 2x, {x5} reached 5x and {x10} reached 10x from signal to peak. A random five-minute reading: {bg} graduated, {b2} reached 2x, {b10} reached 10x.", {
            n: p.n.toLocaleString("en-US"),
            g: pct(p.graduated, p.n),
            x2: pct(p.x2, p.n),
            x5: pct(p.x5, p.n),
            x10: pct(p.x10, p.n),
            bg: pct(b.graduated, b.n),
            b2: pct(b.x2, b.n),
            b10: pct(b.x10, b.n),
          })}
        </p>
      )}
      {big.length ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {big.map((r) => (
            <Big key={r.mint} r={r} />
          ))}
        </div>
      ) : (
        <p className="py-6 text-center text-[12.5px] text-faint">{t("No graded pick has run 3x yet.")}</p>
      )}
      {rest.length > 0 && (
        <div className="mt-3 border-t border-line">
          {rest.map((r) => (
            <div key={r.mint} className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-baseline gap-x-3 border-b border-line py-2 text-[12.5px] last:border-0 sm:grid-cols-[minmax(0,1fr)_70px_minmax(0,200px)_90px_auto]">
              <span className="flex min-w-0 items-baseline gap-2">
                <a href={`/xray?mint=${r.mint}`} className="truncate font-medium text-white hover:underline">
                  ${r.symbol || r.mint.slice(0, 6)}
                </a>
                {r.graduated && <Grad />}
              </span>
              <span className="hidden text-faint tabular-nums sm:block">{day(r.at)}</span>
              <span className="hidden truncate text-right text-fg-2 tabular-nums sm:block">
                {sol(r.capAtSignal)} → {sol(r.peakCap)}
              </span>
              <span className="text-right font-medium text-white tabular-nums">{times(r.multiple)}</span>
              <a href={`/xray?mint=${r.mint}`} className="text-right text-dim hover:text-white">
                {t("X-Ray ↗")}
              </a>
            </div>
          ))}
        </div>
      )}
      <p className="mt-3 text-[12px] leading-[1.55] text-dim">{t("Multiples are from minute five to peak. The peak is the highest cap after it, not a price anyone sold at; most candidates still fall.")}</p>
      </div>
    </details>
  );
}

/** The confirmed record: graded picks through the minute-20 rule, from the minute-20 cap, with the best few as small cards. */
/**
 * The confirmed picks against the coins they were picked from, each from its own minute-20 cap to its peak: every coin
 * still on its curve at minute twenty, and every one of those that passed the same minute-20 rule without the model.
 * What the radar adds is the gap between the columns, not the first column alone.
 */
function Against({ c, rule, alive }: { c: Rates; rule?: Rates; alive: Rates }) {
  const cols: Array<[string, Rates]> = [[t("Confirmed picks"), c], ...(rule && rule.n ? [[t("Minute-20 rule alone"), rule] as [string, Rates]] : []), [t("Every coin alive at minute 20"), alive]];
  const rows: Array<[string, (r: Rates) => number]> = [
    [t("reached 2x"), (r) => r.x2],
    [t("reached 5x"), (r) => r.x5],
    [t("graduated"), (r) => r.graduated],
  ];
  return (
    <div className="mb-3 max-w-[640px] overflow-x-auto">
      <table className="w-full text-[12.5px] tabular-nums">
        <thead>
          <tr className="text-left text-[11.5px] text-dim">
            <th className="py-1.5 pr-3 font-normal">{t("from the minute-20 cap to the peak")}</th>
            {cols.map(([k, r]) => (
              <th key={k} className="py-1.5 pl-3 text-right font-normal">
                {k}
                <span className="block text-faint">{t("{n} coins", { n: r.n.toLocaleString("en-US") })}</span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(([k, f]) => (
            <tr key={k} className="border-t border-line">
              <td className="py-1.5 pr-3 text-fg-2">{k}</td>
              {cols.map(([h, r], i) => (
                <td key={h} className={`py-1.5 pl-3 text-right ${i === 0 ? "text-white" : "text-fg-2"}`}>
                  {pct(f(r), r.n)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-1.5 text-[11.5px] text-faint">{t("A peak is not an exit: these say how often a coin got there, not what a trade made.")}</p>
    </div>
  );
}

export function ConfirmedRecord({ rec }: { rec: RadarRecord | null }) {
  const c = rec?.confirmed;
  if (!c) return null;
  const big = c.top.slice(0, 4);
  return (
    <div className="border-b border-line p-3.5">
      {c.n > 0 ? (
        <p className="mb-3 max-w-[100ch] text-[13px] leading-[1.6] text-fg-2">
          {t("{n} confirmed picks, about {d} a day: {g} graduated, {x2} reached 2x, {x5} reached 5x and {x10} reached 10x from confirmation to peak. The same minute-20 rule applied to every graded pick since the freeze.", {
            n: c.n.toLocaleString("en-US"),
            d: c.perDay ?? "-",
            g: pct(c.graduated, c.n),
            x2: pct(c.x2, c.n),
            x5: pct(c.x5, c.n),
            x10: pct(c.x10, c.n),
          })}
        </p>
      ) : (
        <p className="py-3 text-[12.5px] text-faint">{t("No confirmed pick graded yet.")}</p>
      )}
      {c.n > 0 && rec?.alive20 && rec.alive20.n > 0 && <Against c={c} rule={rec.rule20} alive={rec.alive20} />}
      {big.length > 0 && (
        <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
          {big.map((r) => (
            <a key={r.mint} href={`/xray?mint=${r.mint}`} className="flex min-w-0 flex-col gap-1 rounded-[8px] border border-line bg-night-raised/40 px-3 py-2.5 hover:border-line-2">
              <span className="flex items-baseline gap-2">
                <span className="truncate text-[13px] font-medium text-white">${r.symbol || r.mint.slice(0, 6)}</span>
                <span className="ml-auto shrink-0 text-[11.5px] text-faint tabular-nums">{day(r.at)}</span>
              </span>
              <span className="text-[22px] font-semibold leading-none tracking-[-0.04em] text-white tabular-nums">{times(r.multiple)}</span>
              <span className="truncate text-[11.5px] text-dim tabular-nums">
                {sol(r.capAtSignal)} → {sol(r.peakCap)}
              </span>
            </a>
          ))}
        </div>
      )}
    </div>
  );
}

/** Three runners under the countdown: small, as proof the model has run before it opens. */
export function TopRunners({ rec }: { rec: RadarRecord | null }) {
  const top = rec?.top.slice(0, 3) ?? [];
  if (!top.length) return null;
  return (
    <div className="mb-8 mt-6 flex w-full max-w-[560px] flex-col items-center gap-2">
      <span className="text-[12px] text-dim">{t("Best picks of the silent trial, from signal to peak")}</span>
      <div className="flex w-full flex-wrap justify-center gap-2">
        {top.map((r) => (
          <a key={r.mint} href={`/xray?mint=${r.mint}`} className="flex items-baseline gap-2 rounded-[8px] border border-line bg-night-surface/80 px-3 py-1.5 text-[12.5px] hover:border-line-2">
            <span className="font-medium text-white">${r.symbol || r.mint.slice(0, 6)}</span>
            <span className="font-semibold text-white tabular-nums">{times(r.multiple)}</span>
            <span className="text-faint tabular-nums">{day(r.at)}</span>
          </a>
        ))}
      </div>
      <span className="text-[11.5px] text-faint">{t("The peak is the highest cap after the signal, not a price anyone sold at; most signals still fall.")}</span>
    </div>
  );
}
