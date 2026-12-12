import { useEffect, useMemo, useState } from "react";
import { NODE_URLS } from "../sim/live";
import { t, tChain } from "../i18n";
import { Btn, Page, Panel } from "./site/Panel";

const NORTH = NODE_URLS.find((u) => u.includes("north")) ?? NODE_URLS[0] ?? "";

/** One radar signal as /v1/radar/ledger serves it (apps/node/src/chain/radar-ledger.ts). */
interface Row {
  mint: string;
  symbol: string;
  at: number;
  stage: "candidate" | "confirmed" | "rejected";
  tier: "strong" | "watch" | "rule";
  c5: number;
  cAt?: number;
  c20?: number;
  peak: number | null;
  x: number | null;
  grad: boolean;
  c24?: number | null;
  stops?: string[];
  organic?: string;
  e05?: number;
  ex?: number | null;
}
interface Week {
  week: number;
  confirmed: number;
  x2: number;
  medianX: number | null;
  graduated: number;
  rejected: number;
  rejectedX2: number;
  entryN: number;
  entryX2: number;
}
interface Ledger {
  solUsd: number | null;
  builtAt: number;
  from: number;
  delayMin: number;
  weeks: Week[];
  rows: Row[];
}

type Show = "confirmed" | "rejected" | "all";
const PAGE = 100;

let usd: number | null = null;
const money = (v: number | null | undefined) => {
  if (v == null) return "-";
  if (!usd) return `${v >= 100 ? Math.round(v) : v.toFixed(1)} SOL`;
  const d = v * usd;
  return d >= 1e6 ? `$${(d / 1e6).toFixed(1)}M` : `$${(d / 1e3).toFixed(d >= 1e5 ? 0 : 1)}k`;
};
const times = (v: number | null | undefined) => (v == null ? "-" : `${v >= 10 ? Math.round(v) : v.toFixed(1)}x`);
const pct = (k: number, n: number) => (n ? `${Math.round((k / n) * 100)}%` : "-");
const when = (r: Row) => r.cAt ?? r.at;
const stamp = (ms: number) => new Date(ms).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "UTC" });
const weekName = (ms: number) => new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const stageWord = (r: Row) => (r.stage === "confirmed" ? t("confirmed") : r.stage === "rejected" ? t("stopped at minute 20") : t("minute 5 only"));

/** The radar's public ledger: every signal since it opened, one row each, losers and stopped coins included. */
export default function RadarLedger() {
  const [data, setData] = useState<Ledger | null>(null);
  const [failed, setFailed] = useState(false);
  const [show, setShow] = useState<Show>("confirmed");
  const [week, setWeek] = useState<number | null>(null);
  const [shown, setShown] = useState(PAGE);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let live = true;
    setFailed(false);
    fetch(`${NORTH}/v1/radar/ledger`)
      .then((r) => (r.ok ? (r.json() as Promise<Ledger>) : Promise.reject(new Error(String(r.status)))))
      .then((b) => {
        if (!live || !Array.isArray(b.rows)) return;
        usd = b.solUsd;
        setData(b);
      })
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [tick]);

  const rows = useMemo(() => {
    const all = data?.rows ?? [];
    return all.filter((r) => (show === "all" || r.stage === show) && (week === null || when(r) >= week && when(r) < week + 7 * 86_400_000));
  }, [data, show, week]);
  useEffect(() => setShown(PAGE), [show, week]);

  const withEntry = rows.some((r) => r.e05 != null);
  const total = useMemo(() => {
    const ws = data?.weeks ?? [];
    const sum = (k: keyof Week) => ws.reduce((a, w) => a + (w[k] as number), 0);
    return { confirmed: sum("confirmed"), x2: sum("x2"), graduated: sum("graduated"), rejected: sum("rejected"), rejectedX2: sum("rejectedX2") };
  }, [data]);

  return (
    <Page
      title={t("Radar record")}
      lead={t("Every signal since the radar opened on 27 Nov 2026, one row each. Losers and stopped coins stay on the list. Rows appear an hour after the signal.")}
      side={<Btn href="/radar">{t("Live radar")}</Btn>}
    >
      {data && (
        <p className="mb-3 max-w-[100ch] text-[13.5px] leading-[1.6] text-fg-2">
          {t("{n} confirmed signals so far: {x2} reached 2x from the cap at confirmation, {g} graduated.", {
            n: total.confirmed.toLocaleString("en-US"),
            x2: pct(total.x2, total.confirmed),
            g: pct(total.graduated, total.confirmed),
          })}{" "}
          <span className="text-dim">
            {t("{n} candidates were stopped at minute 20; {x2} of them still reached 2x from their minute-5 cap, a different starting point, so the two rates are not one against the other.", {
              n: total.rejected.toLocaleString("en-US"),
              x2: pct(total.rejectedX2, total.rejected),
            })}
          </span>
        </p>
      )}

      <Panel title={t("By week")} meta={t("weeks start Monday, UTC")} className="mb-3" bodyClass="p-0">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-left text-[12.5px] tabular-nums">
            <thead className="text-[11.5px] text-faint">
              <tr className="border-b border-line">
                <th className="px-3.5 py-2 font-normal">{t("Week of")}</th>
                <th className="px-3.5 py-2 text-right font-normal">{t("Confirmed")}</th>
                <th className="px-3.5 py-2 text-right font-normal">{t("Reached 2x")}</th>
                <th className="px-3.5 py-2 text-right font-normal">{t("Median best")}</th>
                <th className="px-3.5 py-2 text-right font-normal">{t("Graduated")}</th>
                <th className="px-3.5 py-2 text-right font-normal">{t("From real entry, 2x")}</th>
                <th className="px-3.5 py-2 text-right font-normal">{t("Stopped at 20")}</th>
              </tr>
            </thead>
            <tbody>
              {(data?.weeks ?? []).map((w) => (
                <tr
                  key={w.week}
                  onClick={() => setWeek((v) => (v === w.week ? null : w.week))}
                  className={`cursor-pointer border-b border-line last:border-0 hover:bg-night-raised ${week === w.week ? "bg-night-raised" : ""}`}
                >
                  <td className="px-3.5 py-2 text-white">{weekName(w.week)}</td>
                  <td className="px-3.5 py-2 text-right text-fg-2">{w.confirmed}</td>
                  <td className="px-3.5 py-2 text-right text-fg-2">
                    {w.x2} <span className="text-faint">· {pct(w.x2, w.confirmed)}</span>
                  </td>
                  <td className="px-3.5 py-2 text-right text-fg-2">{times(w.medianX)}</td>
                  <td className="px-3.5 py-2 text-right text-fg-2">{pct(w.graduated, w.confirmed)}</td>
                  <td className="px-3.5 py-2 text-right text-fg-2">{w.entryN ? `${w.entryX2} of ${w.entryN}` : "-"}</td>
                  <td className="px-3.5 py-2 text-right text-dim">{w.rejected}</td>
                </tr>
              ))}
              {!data &&
                Array.from({ length: 3 }, (_, i) => (
                  <tr key={i} className="border-b border-line">
                    <td colSpan={7} className="h-9 animate-pulse bg-night-raised/40" />
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </Panel>

      <Panel
        title={t("Every signal")}
        meta={data ? t("{n} rows{w}", { n: rows.length.toLocaleString("en-US"), w: week !== null ? ` · ${t("week of {d}", { d: weekName(week) })}` : "" }) : undefined}
        bodyClass="p-0"
      >
        <div className="flex flex-wrap items-center gap-1.5 border-b border-line px-3.5 py-2.5">
          {(["confirmed", "rejected", "all"] as const).map((k) => (
            <button
              key={k}
              type="button"
              aria-pressed={show === k}
              onClick={() => setShow(k)}
              className={`min-h-[32px] rounded-[6px] border px-2.5 text-[12.5px] ${show === k ? "border-white text-white" : "border-line-2 text-dim hover:text-white"}`}
            >
              {t(k === "confirmed" ? "Confirmed" : k === "rejected" ? "Stopped at minute 20" : "All")}
            </button>
          ))}
          {week !== null && (
            <button type="button" onClick={() => setWeek(null)} className="min-h-[32px] rounded-[6px] border border-line-2 px-2.5 text-[12.5px] text-dim hover:text-white">
              {t("All weeks")} ×
            </button>
          )}
        </div>
        {failed && !data && (
          <div className="flex items-center justify-between gap-3 px-3.5 py-6 text-[12.5px] text-dim">
            {t("The record did not load.")}
            <Btn onClick={() => setTick((n) => n + 1)}>{t("Retry")}</Btn>
          </div>
        )}
        {!data && !failed && Array.from({ length: 6 }, (_, i) => <div key={i} className="h-[52px] animate-pulse border-b border-line bg-night-raised/40" />)}
        {data && !rows.length && <p className="px-3.5 py-8 text-center text-[12.5px] text-faint">{t("No signals here.")}</p>}

        {rows.length > 0 && (
          <>
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full min-w-[900px] text-left text-[12.5px] tabular-nums">
                <thead className="text-[11.5px] text-faint">
                  <tr className="border-b border-line">
                    <th className="px-3.5 py-2 font-normal">{t("When, UTC")}</th>
                    <th className="px-3.5 py-2 font-normal">{t("Coin")}</th>
                    <th className="px-3.5 py-2 font-normal">{t("Stage")}</th>
                    <th className="px-3.5 py-2 text-right font-normal">{t("Cap at minute 5")}</th>
                    <th className="px-3.5 py-2 text-right font-normal">{t("Cap at confirmation")}</th>
                    <th className="px-3.5 py-2 text-right font-normal">{t("Highest after")}</th>
                    {withEntry && <th className="px-3.5 py-2 text-right font-normal">{t("Real entry")}</th>}
                    {withEntry && <th className="px-3.5 py-2 text-right font-normal">{t("Best from entry")}</th>}
                    <th className="px-3.5 py-2 text-right font-normal">{t("Graduated")}</th>
                    {show !== "confirmed" && <th className="px-3.5 py-2 font-normal">{t("Why stopped")}</th>}
                  </tr>
                </thead>
                <tbody>
                  {rows.slice(0, shown).map((r) => (
                    <tr key={r.mint} className="border-b border-line last:border-0">
                      <td className="whitespace-nowrap px-3.5 py-2 text-dim">{stamp(when(r))}</td>
                      <td className="px-3.5 py-2">
                        <a href={`/xray?mint=${r.mint}`} className="font-medium text-white hover:underline">
                          ${r.symbol || r.mint.slice(0, 6)}
                        </a>
                      </td>
                      <td className="px-3.5 py-2 text-dim">{stageWord(r)}</td>
                      <td className="px-3.5 py-2 text-right text-fg-2">{money(r.c5)}</td>
                      <td className="px-3.5 py-2 text-right text-fg-2">{money(r.c20)}</td>
                      <td className={`px-3.5 py-2 text-right ${r.x != null && r.x >= 2 ? "text-white" : "text-fg-2"}`}>
                        {r.peak == null ? "-" : `${money(r.peak)} · ${times(r.x)}`}
                      </td>
                      {withEntry && <td className="px-3.5 py-2 text-right text-fg-2">{money(r.e05)}</td>}
                      {withEntry && <td className="px-3.5 py-2 text-right text-fg-2">{times(r.ex)}</td>}
                      <td className="px-3.5 py-2 text-right text-fg-2">{r.peak == null ? "-" : t(r.grad ? "yes" : "no")}</td>
                      {show !== "confirmed" && (
                        <td className="max-w-[320px] truncate px-3.5 py-2 text-dim" title={r.stops?.map((s) => tChain(s)).join(" · ")}>
                          {r.stops?.length ? r.stops.map((s) => tChain(s)).join(" · ") : r.stage === "rejected" ? t("did not rise 20% by minute 20, or the dev sold half") : ""}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="md:hidden">
              {rows.slice(0, shown).map((r) => (
                <div key={r.mint} className="flex flex-col gap-1.5 border-b border-line px-3.5 py-3 text-[12.5px] last:border-0">
                  <div className="flex items-baseline gap-2">
                    <a href={`/xray?mint=${r.mint}`} className="truncate text-[15px] font-medium tracking-[-0.02em] text-white hover:underline">
                      ${r.symbol || r.mint.slice(0, 6)}
                    </a>
                    <span className="text-dim">{stageWord(r)}</span>
                    <span className="ml-auto shrink-0 text-faint tabular-nums">{stamp(when(r))}</span>
                  </div>
                  <div className="grid grid-cols-3 gap-2 tabular-nums">
                    <Num k={t(r.stage === "confirmed" ? "At confirmation" : "At minute 5")} v={money(r.c20 ?? r.c5)} />
                    <Num k={t("Highest after")} v={r.peak == null ? "-" : money(r.peak)} x={times(r.x)} />
                    <Num k={r.e05 != null ? t("From real entry") : t("Graduated")} v={r.e05 != null ? times(r.ex) : r.peak == null ? "-" : t(r.grad ? "yes" : "no")} />
                  </div>
                  {r.stops?.length ? <p className="text-[12px] text-dim">{r.stops.map((s) => tChain(s)).join(" · ")}</p> : null}
                </div>
              ))}
            </div>
            {rows.length > shown && (
              <button type="button" onClick={() => setShown((n) => n + PAGE)} className="min-h-[44px] w-full border-t border-line px-3.5 py-3 text-center text-[12.5px] text-fg-2 hover:text-white">
                {t("Show {n} more", { n: Math.min(PAGE, rows.length - shown) })}
              </button>
            )}
          </>
        )}
      </Panel>
      <p className="mt-3 max-w-[100ch] text-[12px] leading-[1.6] text-faint">
        {t("A peak is not an exit: it says how high a coin went after the signal, not what a trade made. Confirmed signals are measured from the cap at minute 20, the rest from minute 5. From 12 Dec 2026 each confirmed signal also has a real entry: a 0.5 SOL buy 30 s after the confirmation, with its price impact, fees not counted.")}
      </p>
    </Page>
  );
}

function Num({ k, v, x }: { k: string; v: string; x?: string }) {
  return (
    <span className="flex min-w-0 flex-col gap-0.5">
      <span className="truncate text-[11px] text-faint">{k}</span>
      <span className="truncate text-fg-2">
        {v}
        {x && x !== "-" ? <span className="text-faint"> · {x}</span> : null}
      </span>
    </span>
  );
}
