import { useEffect, useMemo, useRef, useState } from "react";
import { NODE_URLS } from "../sim/live";
import { t } from "../i18n";
import { Panel, Tile } from "../components/site/Panel";
import LaunchField, { type FieldCoin } from "../components/lab/LaunchField";
import SegmentedControl from "../components/ui/SegmentedControl";
import Slider from "../components/ui/Slider";

/**
 * ZOO Odds Lab: our minute-five odds graded on CoinGecko's onchain candles (north /v1/lab/*), and a strategy replayed
 * on the same candles with a fee and slippage on every fill. The API key stays on north; this page reads only our API.
 */
const NORTH = NODE_URLS.find((u) => u.includes("north")) ?? NODE_URLS[0] ?? "";
const CG_URL = "https://www.coingecko.com/en/api";

interface Bin {
  from: number;
  to: number;
  coins: number;
  predicted: number;
  actual: number;
}
interface Miss {
  mint: string;
  symbol: string;
  at: number;
  p: number;
  lineUsd: number;
  peakUsd: number | null;
  listed: boolean;
  launches?: number;
}
interface Rung {
  capSol: number;
  base: number | null;
  bins: Bin[];
  auc: number | null;
  misses?: { likedButFailed: Miss[]; doubtedButPassed: Miss[] };
}
interface Calibration {
  source: string;
  solUsd?: number | null;
  coins: number;
  listed: number;
  notListed: number;
  queued: number;
  since: number | null;
  rungs: Rung[];
}
interface Trade {
  mint: string;
  symbol: string;
  entryUsd: number;
  pnlPct: number;
  exit: string;
  heldMin: number;
}
interface Backtest {
  trades: number;
  winRate: number | null;
  meanPct: number;
  medianPct: number | null;
  worstPct: number | null;
  bestPct: number | null;
  exits: Record<string, number>;
  sample: Trade[];
  noMarket?: number;
}

const pct = (v: number | null | undefined, digits?: number) => {
  if (v == null) return "-";
  const x = v * 100;
  if (x > 0 && x < 0.01) return "<0.01%";
  const d = digits ?? (x === 0 ? 0 : x < 1 ? 2 : x < 10 ? 1 : 0);
  return `${x.toFixed(d)}%`;
};
const usd = (v: number | null) => (v == null ? "-" : v >= 1e6 ? `$${(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `$${(v / 1e3).toFixed(v >= 1e5 ? 0 : 1)}K` : `$${Math.round(v)}`);
const signed = (v: number | null) => (v == null ? "-" : `${v > 0 ? "+" : ""}${v.toFixed(1)}%`);
const sym = (c: { symbol: string; mint: string }) => c.symbol.replace(/^\$+/, "") || c.mint.slice(0, 6);
const day = (ms: number) => new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const rungLabel = (capSol: number, solUsd: number | null | undefined) => (solUsd ? `$${Math.round((capSol * solUsd) / 1000)}K` : `${capSol} SOL`);

function useJson<T>(url: string | null): { data: T | null; loading: boolean; failed: boolean } {
  const [state, set] = useState<{ data: T | null; loading: boolean; failed: boolean }>({ data: null, loading: Boolean(url), failed: false });
  useEffect(() => {
    if (!url) return;
    let live = true;
    set((s) => ({ ...s, loading: true }));
    const timer = setTimeout(() => {
      fetch(url)
        .then((r) => (r.ok ? (r.json() as Promise<T>) : Promise.reject(new Error(String(r.status)))))
        .then((d) => live && set({ data: d, loading: false, failed: false }))
        .catch(() => live && set((s) => ({ ...s, loading: false, failed: true })));
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [url]);
  return state;
}

/* The reliability chart: what the odds said (x) against how often coins passed (y), both on a square-root scale so the
   small odds where most launches sit stay readable. On the diagonal the odds were right; a dot's area is its coin count. */
const TICKS = [0, 0.01, 0.05, 0.1, 0.25, 0.5, 1];
function Reliability({ rung, label }: { rung: Rung; label: string }) {
  const [hover, setHover] = useState<number | null>(null);
  // Drawn at the box's own width so the 11px labels stay 11px on a phone.
  const box = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(520);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(300, Math.round(e!.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const H = Math.round(Math.min(380, Math.max(280, W * 0.68)));
  const pad = { l: 54, r: 14, t: 14, b: 38 };
  const sx = (v: number) => pad.l + Math.sqrt(Math.max(0, Math.min(1, v))) * (W - pad.l - pad.r);
  const sy = (v: number) => H - pad.b - Math.sqrt(Math.max(0, Math.min(1, v))) * (H - pad.t - pad.b);
  const most = Math.max(1, ...rung.bins.map((b) => b.coins));
  const r = (n: number) => 3 + Math.sqrt(n / most) * 11;
  const h = hover !== null ? rung.bins[hover] : null;
  return (
    <div ref={box} className="relative">
      <svg viewBox={`0 0 ${W} ${H}`} className="block h-auto w-full" role="img" aria-label={t("Odds against outcomes for the {c} line", { c: label })}>
        {TICKS.map((v) => (
          <g key={v}>
            <line x1={sx(v)} x2={sx(v)} y1={pad.t} y2={H - pad.b} stroke="#18201c" />
            <line x1={pad.l} x2={W - pad.r} y1={sy(v)} y2={sy(v)} stroke="#18201c" />
            <text x={sx(v)} y={H - pad.b + 16} textAnchor="middle" fontSize="11" fill="#7d8681">
              {v * 100}%
            </text>
            <text x={pad.l - 8} y={sy(v) + 4} textAnchor="end" fontSize="11" fill="#7d8681">
              {v * 100}%
            </text>
          </g>
        ))}
        <line x1={sx(0)} y1={sy(0)} x2={sx(1)} y2={sy(1)} stroke="#4a524e" strokeDasharray="4 4" />
        {rung.base != null && <line x1={pad.l} x2={W - pad.r} y1={sy(rung.base)} y2={sy(rung.base)} stroke="#aab2ad" strokeWidth="0.8" strokeDasharray="1 3" />}
        <text x={W / 2} y={H - 4} textAnchor="middle" fontSize="11" fill="#aab2ad">
          {t("What our odds said at minute five")}
        </text>
        <text transform={`translate(11 ${(H - pad.b + pad.t) / 2}) rotate(-90)`} textAnchor="middle" fontSize="11" fill="#aab2ad">
          {t("How many passed, on CoinGecko candles")}
        </text>
        {rung.bins.map((b, i) => {
          const few = b.coins < 20;
          return (
            <circle
              key={b.from}
              cx={sx(b.predicted)}
              cy={sy(b.actual)}
              r={r(b.coins)}
              fill={few ? "#030504" : "#ffffff"}
              fillOpacity={few ? 1 : hover === i ? 1 : 0.85}
              stroke="#ffffff"
              strokeWidth={few ? 1.2 : 0}
              tabIndex={0}
              onMouseEnter={() => setHover(i)}
              onMouseLeave={() => setHover(null)}
              onFocus={() => setHover(i)}
              onBlur={() => setHover(null)}
              className="cursor-default outline-none"
            />
          );
        })}
      </svg>
      {h && (
        <div className="pointer-events-none absolute left-14 top-3 rounded-[8px] border border-line-2 bg-night-raised px-3 py-2 text-[12px] leading-[1.5] text-fg-2">
          <div className="font-medium text-white">{t("Odds {a} to {b}", { a: pct(h.from), b: pct(h.to) })}</div>
          <div>{t("{n} coins · said {p} · passed {a}", { n: h.coins.toLocaleString("en-US"), p: pct(h.predicted), a: pct(h.actual) })}</div>
          {h.coins < 20 && <div className="text-faint">{t("Too few coins to judge yet")}</div>}
        </div>
      )}
      <div className="mt-1 flex flex-wrap gap-x-5 gap-y-1 px-1 text-[11.5px] text-dim">
        <span className="flex items-center gap-1.5">
          <svg width="18" height="6" aria-hidden="true">
            <line x1="0" y1="3" x2="18" y2="3" stroke="#4a524e" strokeDasharray="4 4" />
          </svg>
          {t("odds were exactly right")}
        </span>
        <span className="flex items-center gap-1.5">
          <svg width="18" height="6" aria-hidden="true">
            <line x1="0" y1="3" x2="18" y2="3" stroke="#aab2ad" strokeDasharray="1 3" />
          </svg>
          {t("the average launch")}
        </span>
        <span className="flex items-center gap-1.5">
          <span className="inline-block size-2 rounded-full border border-white" />
          {t("under 20 coins")}
        </span>
      </div>
    </div>
  );
}

/** One plain sentence per rung: the best-filled bin above the average, against the average launch. */
function Reading({ rung, label }: { rung: Rung; label: string }) {
  const strong = [...rung.bins].filter((b) => b.coins >= 20 && rung.base != null && b.predicted > rung.base * 2).sort((a, b) => b.from - a.from)[0];
  const low = rung.bins[0];
  return (
    <div className="flex flex-col gap-3 text-[13px] leading-[1.6] text-fg-2">
      <div className="mb-1 flex items-baseline gap-3">
        <span className="text-[40px] font-semibold leading-none tracking-[-0.04em] text-white tabular-nums">{rung.auc?.toFixed(2) ?? "-"}</span>
        <span className="text-[12.5px] text-dim">{t("AUC on CoinGecko candles · 0.5 is a coin flip")}</span>
      </div>
      {rung.base != null && <p>{t("Of every graded launch, {b} passed {c} within a day of launch.", { b: pct(rung.base), c: label })}</p>}
      {strong && rung.base != null && (
        <p>
          {t("Launches our odds put at {a} to {z} passed {p} of the time, {m}x the average launch.", { a: pct(strong.from), z: pct(strong.to), p: pct(strong.actual), m: (strong.actual / rung.base).toFixed(1) })}
        </p>
      )}
      {low && low.coins >= 20 && <p>{t("The {n} launches it gave under {z} passed {p} of the time.", { n: low.coins.toLocaleString("en-US"), z: pct(low.to), p: pct(low.actual) })}</p>}
      <p className="text-dim">{t("AUC is the chance a launch that passed was ranked above one that did not.")}</p>
    </div>
  );
}

function MissRow({ m }: { m: Miss }) {
  return (
    <a href={`/xray?mint=${m.mint}`} className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-baseline gap-x-3 border-b border-line py-2 text-[12.5px] last:border-0 hover:bg-night-raised/40">
      <span className="flex min-w-0 items-baseline gap-2">
        <span className="truncate font-medium text-white">${sym(m)}</span>
        {(m.launches ?? 1) > 1 && <span className="shrink-0 rounded-[4px] border border-line-2 px-[5px] text-[10.5px] leading-4 text-dim tabular-nums">{t("{n} launches", { n: m.launches ?? 1 })}</span>}
        <span className="shrink-0 text-faint tabular-nums">{day(m.at)}</span>
      </span>
      <span className="text-right text-fg-2 tabular-nums">{t("odds {p}", { p: pct(m.p) })}</span>
      <span className="w-[132px] text-right text-dim tabular-nums">{!m.listed ? t("not on CoinGecko") : m.peakUsd == null ? t("no trades after min 5") : t("peak {v}", { v: usd(m.peakUsd) })}</span>
    </a>
  );
}

const ENTRIES = ["5", "10", "20", "60"];
const TPS: Array<{ value: string; label: string }> = [
  { value: "1.5:0.5,2:0.5", label: "1.5x, 2x" },
  { value: "2:0.5,3:0.5", label: "2x, 3x" },
  { value: "2:1", label: "2x" },
  { value: "3:0.5,10:0.5", label: "3x, 10x" },
];
const HOLDS = [
  { value: "60", label: "1 h" },
  { value: "360", label: "6 h" },
  { value: "1440", label: "24 h" },
];
const SIZES = ["0.1", "0.5", "1", "5"];

function Field({ k, v, children }: { k: string; v?: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between text-[12px]">
        <span className="text-dim">{k}</span>
        {v && <span className="font-medium text-white tabular-nums">{v}</span>}
      </div>
      {children}
    </div>
  );
}

function BacktestPanel({ cal }: { cal: Calibration }) {
  const [rung, setRung] = useState("1");
  const [minP, setMinP] = useState(0.1);
  const [entry, setEntry] = useState("5");
  const [tp, setTp] = useState(TPS[0]!.value);
  const [stop, setStop] = useState(0.4);
  const [hold, setHold] = useState("360");
  const [size, setSize] = useState("0.5");
  const url = `${NORTH}/v1/lab/backtest?rung=${rung}&minP=${minP}&entry=${entry}&tp=${encodeURIComponent(tp)}&stop=${stop}&hold=${hold}&size=${size}&fee=1`;
  const { data: bt, loading, failed } = useJson<Backtest>(url);
  const rungs = cal.rungs.map((r, i) => ({ value: String(i), label: rungLabel(r.capSol, cal.solUsd) }));
  const exits = bt ? Object.entries(bt.exits).sort((a, b) => b[1] - a[1]) : [];
  return (
    <Panel title={t("Replay a strategy")} meta={t("on the same CoinGecko candles · 1% fee and slippage on every fill")} className="lg:col-span-12" bodyClass="grid gap-0 lg:grid-cols-12">
      <div className="flex flex-col gap-5 border-b border-line p-4 lg:col-span-4 lg:border-b-0 lg:border-r">
        <Field k={t("Buy coins whose odds to pass")}>
          <SegmentedControl label={t("Market cap line")} options={rungs} value={rung} onChange={setRung} />
        </Field>
        <Field k={t("were at least")} v={pct(minP, 0)}>
          <Slider label={t("Minimum odds")} value={minP} onChange={setMinP} min={0} max={0.5} step={0.01} />
        </Field>
        <Field k={t("Buy at minute")}>
          <SegmentedControl label={t("Entry minute")} options={ENTRIES.map((e) => ({ value: e, label: e }))} value={entry} onChange={setEntry} />
        </Field>
        <Field k={t("Take profit, half at each step")}>
          <SegmentedControl label={t("Take profit")} options={TPS.map((x) => ({ value: x.value, label: x.label }))} value={tp} onChange={setTp} />
        </Field>
        <Field k={t("Stop loss below entry")} v={`-${Math.round(stop * 100)}%`}>
          <Slider label={t("Stop loss")} value={stop} onChange={setStop} min={0.1} max={0.9} step={0.05} />
        </Field>
        <div className="grid grid-cols-2 gap-4">
          <Field k={t("Sell the rest after")}>
            <SegmentedControl label={t("Longest hold")} options={HOLDS} value={hold} onChange={setHold} />
          </Field>
          <Field k={t("Size, SOL")}>
            <SegmentedControl label={t("Size per trade")} options={SIZES.map((s) => ({ value: s, label: s }))} value={size} onChange={setSize} />
          </Field>
        </div>
      </div>
      <div className={`min-w-0 p-4 transition-opacity lg:col-span-8 ${loading ? "opacity-60" : ""}`} aria-busy={loading}>
        {failed && !bt && <p className="py-10 text-center text-[12.5px] text-faint">{t("The lab did not answer. Try again in a minute.")}</p>}
        {bt && (
          <>
            {bt.trades > 0 && (
              <p className="mb-3 text-[15px] font-medium leading-[1.45] tracking-[-0.01em] text-white">
                {bt.meanPct < 0
                  ? t("After costs this rule lost {x} a trade on average over {n} trades.", { x: `${Math.abs(bt.meanPct).toFixed(1)}%`, n: bt.trades })
                  : t("After costs this rule made {x} a trade on average over {n} trades.", { x: `${bt.meanPct.toFixed(1)}%`, n: bt.trades })}
              </p>
            )}
            <div className="grid grid-cols-2 overflow-hidden rounded-[10px] border border-line sm:grid-cols-4 [&>*]:border-line [&>*:nth-child(-n+2)]:border-b sm:[&>*:nth-child(-n+2)]:border-b-0 [&>*:not(:last-child)]:sm:border-r [&>*:nth-child(odd)]:border-r">
              <Tile k={t("Trades")} v={bt.trades.toLocaleString("en-US")} sub={t("passed the filter")} />
              <Tile k={t("Won")} v={bt.winRate == null ? "-" : `${bt.winRate}%`} sub={t("above entry, after costs")} />
              <Tile k={t("Average trade")} v={signed(bt.meanPct)} tone={bt.meanPct < 0 ? "danger" : "fg"} sub={t("median {m}", { m: signed(bt.medianPct) })} />
              <Tile k={t("Range")} v={<span className="text-[20px]">{`${signed(bt.worstPct)} / ${signed(bt.bestPct)}`}</span>} sub={t("worst / best trade")} />
            </div>
            {exits.length > 0 && (
              <p className="mt-3 text-[12.5px] text-dim">
                {t("How trades closed")}: {exits.map(([k, n]) => `${t(k)} ${n}`).join(" · ")}
              </p>
            )}
            {bt.trades === 0 ? (
              <p className="py-8 text-center text-[12.5px] text-faint">{t("No graded coin passed this filter. Lower the odds or pick a lower line.")}</p>
            ) : (
              <div className="mt-3 border-t border-line">
                <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] gap-x-3 py-2 text-[11.5px] text-faint sm:grid-cols-[minmax(0,1fr)_90px_110px_70px_80px]">
                  <span>{t("Best five and worst five")}</span>
                  <span className="hidden text-right sm:block">{t("entry cap")}</span>
                  <span className="hidden text-right sm:block">{t("closed by")}</span>
                  <span className="text-right">{t("held")}</span>
                  <span className="text-right">{t("result")}</span>
                </div>
                {bt.sample.map((x, i) => (
                  <a key={`${x.mint}${i}`} href={`/xray?mint=${x.mint}`} className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-baseline gap-x-3 border-t border-line py-2 text-[12.5px] hover:bg-night-raised/40 sm:grid-cols-[minmax(0,1fr)_90px_110px_70px_80px]">
                    <span className="truncate font-medium text-white">${sym(x)}</span>
                    <span className="hidden text-right text-fg-2 tabular-nums sm:block">{usd(x.entryUsd)}</span>
                    <span className="hidden text-right text-dim sm:block">{t(x.exit)}</span>
                    <span className="text-right text-dim tabular-nums">{x.heldMin >= 120 ? `${Math.round(x.heldMin / 60)} h` : `${x.heldMin} min`}</span>
                    <span className={`text-right font-medium tabular-nums ${x.pnlPct < 0 ? "text-danger" : "text-white"}`}>{signed(x.pnlPct)}</span>
                  </a>
                ))}
              </div>
            )}
            <p className="mt-3 text-[12px] leading-[1.55] text-dim">{t("Each trade buys at the close of the entry minute's candle, sells in steps when a later candle's high reaches the target and stops out when a low breaks the stop. Slippage is the size against the pool's depth at that cap, paid in and out. Candles are a minute wide, so a wick inside one minute can fill better than a real order would.")}</p>
          </>
        )}
      </div>
    </Panel>
  );
}

/** The share that passed the line among the top 5% by odds and among the rest, weighted, and their ratio. */
function findingOf(coins: FieldCoin[], rung: number, lineSol: number) {
  const s = [...coins].sort((a, b) => (b[2 + rung] as number) - (a[2 + rung] as number));
  const total = s.reduce((a, c) => a + c[8], 0);
  let w = 0;
  const top = { w: 0, hit: 0 };
  const rest = { w: 0, hit: 0 };
  for (const c of s) {
    const g = w < total * 0.05 ? top : rest;
    w += c[8];
    g.w += c[8];
    if (c[6] >= lineSol) g.hit += c[8];
  }
  if (!top.w || !rest.w || !rest.hit) return null;
  const a = top.hit / top.w;
  const b = rest.hit / rest.w;
  return { top: a, rest: b, multiple: a / b >= 10 ? Math.round(a / b) : Math.round((a / b) * 10) / 10 };
}

export default function Lab() {
  const { data: cal, failed } = useJson<Calibration>(`${NORTH}/v1/lab/calibration`);
  const [k, setK] = useState("1");
  const rung = cal?.rungs[Number(k)];
  const label = rung ? rungLabel(rung.capSol, cal?.solUsd) : "";
  const options = useMemo(() => (cal ? cal.rungs.map((r, i) => ({ value: String(i), label: rungLabel(r.capSol, cal.solUsd) })) : []), [cal]);
  const fieldData = useJson<{ lines: number[]; coins: FieldCoin[] }>(`${NORTH}/v1/lab/field`).data;
  const finding = useMemo(() => (fieldData && rung ? findingOf(fieldData.coins, Number(k), rung.capSol) : null), [fieldData, rung, k]);
  return (
    <div className="mx-auto max-w-[1440px] px-4 pb-10 pt-8 sm:px-5 sm:pt-12">
      {!cal && !failed && <p className="rounded-[12px] border border-line bg-night-surface py-16 text-center text-[13px] text-faint">{t("Reading the lab…")}</p>}
      {failed && !cal && <p className="rounded-[12px] border border-line bg-night-surface py-16 text-center text-[13px] text-faint">{t("The lab did not answer. Try again in a minute.")}</p>}
      {cal && rung && (
        <div className="grid gap-3 lg:grid-cols-12">
          <header className="mb-6 grid gap-x-10 gap-y-5 lg:col-span-12 lg:grid-cols-12 lg:items-end">
            <h1 className="max-w-[22ch] text-balance text-[32px] font-semibold leading-[1.06] tracking-[-0.04em] text-white sm:text-[44px] lg:col-span-7 lg:text-[52px]">
              {finding
                ? t("Launches our odds put in the top 5% passed {c} {m}x as often as the rest.", { c: label, m: finding.multiple })
                : t("Our minute-five odds, graded on data that is not ours.")}
            </h1>
            <div className="lg:col-span-5">
              <p className="max-w-[60ch] text-[14.5px] leading-[1.6] text-fg-2">
                {t("ZOO Odds Lab. At minute five we put odds on every pump.fun launch passing four market caps. A day later each one is graded on CoinGecko's onchain candles, not on our own stream, and dead coins count against us.")}
              </p>
              <a href={CG_URL} target="_blank" rel="noopener noreferrer" className="mt-3 inline-block text-[12.5px] text-dim underline decoration-line-2 underline-offset-4 hover:text-white">
                {t("Data provided by CoinGecko")}
              </a>
            </div>
            <dl className="grid grid-cols-2 gap-x-6 gap-y-3 border-t border-line pt-4 sm:grid-cols-4 lg:col-span-12">
              {[
                [cal.coins.toLocaleString("en-US"), t("launches graded")],
                [cal.notListed.toLocaleString("en-US"), t("not on CoinGecko, counted as failed")],
                [cal.queued.toLocaleString("en-US"), t("waiting for their first day")],
                [cal.since ? day(cal.since) : "-", t("first launch graded")],
              ].map(([v, k]) => (
                <div key={k} className="min-w-0">
                  <dt className="text-[12px] text-dim">{k}</dt>
                  <dd className="mt-1 text-[20px] font-medium tracking-[-0.02em] text-white tabular-nums">{v}</dd>
                </div>
              ))}
            </dl>
          </header>

          <section className="rounded-[12px] border border-line bg-night-surface lg:col-span-12" aria-labelledby="field-h">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line px-4 py-3">
              <h2 id="field-h" className="text-[13px] font-medium text-white">
                {t("Every launch, ordered by our odds")}
              </h2>
              <SegmentedControl label={t("Market cap line")} options={options} value={k} onChange={setK} />
              <span className="ml-auto flex flex-wrap items-center gap-x-4 gap-y-1 text-[11.5px] text-dim">
                <span className="flex items-center gap-1.5">
                  <i className="inline-block size-2 bg-white" />
                  {t("passed {c}", { c: label })}
                </span>
                <span className="flex items-center gap-1.5">
                  <i className="inline-block size-2 bg-[#26302b]" />
                  {t("did not")}
                </span>
                <span className="flex items-center gap-1.5">
                  <i className="inline-block size-2 border border-line-2 bg-[#121815]" />
                  {t("not on CoinGecko")}
                </span>
              </span>
            </div>
            <div className="px-4 pb-3 pt-5">
              {fieldData ? (
                <LaunchField coins={fieldData.coins} rung={Number(k)} lineSol={rung.capSol} solUsd={cal.solUsd ?? 0} height={typeof window !== "undefined" && window.innerWidth < 640 ? 200 : 280} />
              ) : (
                <div className="h-[280px] animate-pulse rounded-[6px] bg-night-raised/50" />
              )}
              {finding && (
                <p className="mt-1 max-w-[100ch] text-[12.5px] leading-[1.6] text-dim">
                  {t("Hover a square for the coin, click to open it in the X-Ray. In the top 5% by odds {a} passed, in the other 95% {b}. Launches with fewer than ten buyers at minute five are sampled one in ten and weigh ten in these rates.", { a: pct(finding.top), b: pct(finding.rest) })}
                </p>
              )}
            </div>
          </section>

          <Panel title={t("Were the odds right?")} meta={t("one dot per odds band")} className="lg:col-span-7" bodyClass="p-3">
            <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-2 px-1">
              <span className="text-[12px] text-dim">{t("Chance to pass")}</span>
              <SegmentedControl label={t("Market cap line")} options={options} value={k} onChange={setK} />
            </div>
            <Reliability rung={rung} label={label} />
          </Panel>

          <Panel title={t("Reading it")} meta={t("to pass {c}", { c: label })} className="lg:col-span-5" bodyClass="flex flex-col p-0">
            <div className="p-4">
              <Reading rung={rung} label={label} />
            </div>
            <div className="mt-auto border-t border-line">
              <div className="grid grid-cols-4 gap-x-2 px-4 py-2 text-[11.5px] text-faint">
                <span>{t("odds band")}</span>
                <span className="text-right">{t("coins")}</span>
                <span className="text-right">{t("said")}</span>
                <span className="text-right">{t("passed")}</span>
              </div>
              {rung.bins.map((b) => (
                <div key={b.from} className={`grid grid-cols-4 gap-x-2 border-t border-line px-4 py-1.5 text-[12.5px] tabular-nums ${b.coins < 20 ? "text-faint" : "text-fg-2"}`}>
                  <span>
                    {pct(b.from)} - {pct(b.to)}
                  </span>
                  <span className="text-right">{b.coins.toLocaleString("en-US")}</span>
                  <span className="text-right">{pct(b.predicted)}</span>
                  <span className={`text-right ${b.coins < 20 ? "" : "font-medium text-white"}`}>{pct(b.actual)}</span>
                </div>
              ))}
            </div>
          </Panel>

          {rung.misses && (
            <Panel title={t("Where it was wrong")} meta={t("the {c} line · open any coin in the X-Ray", { c: label })} className="lg:col-span-12" bodyClass="grid gap-0 md:grid-cols-2">
              <div className="border-b border-line p-4 md:border-b-0 md:border-r">
                <h3 className="mb-1 text-[13px] font-medium text-white">{t("Liked most, never got there")}</h3>
                <p className="mb-2 text-[12px] text-dim">{t("The highest odds among launches that did not pass.")}</p>
                {rung.misses.likedButFailed.map((m) => (
                  <MissRow key={m.mint} m={m} />
                ))}
              </div>
              <div className="p-4">
                <h3 className="mb-1 text-[13px] font-medium text-white">{t("Doubted most, passed anyway")}</h3>
                <p className="mb-2 text-[12px] text-dim">{t("The lowest odds among launches that passed.")}</p>
                {rung.misses.doubtedButPassed.length ? rung.misses.doubtedButPassed.map((m) => <MissRow key={m.mint} m={m} />) : <p className="py-4 text-[12.5px] text-faint">{t("None passed this line yet.")}</p>}
              </div>
            </Panel>
          )}

          <BacktestPanel cal={cal} />

          <Panel title={t("How the lab works")} meta={t("built 1 Dec 2026 for this page")} className="lg:col-span-12" bodyClass="grid gap-x-8 gap-y-3 p-4 text-[12.5px] leading-[1.6] text-fg-2 md:grid-cols-2">
            <p>{t("At minute five our stream reads each pump.fun launch and the odds model gives it a chance to pass four market caps. Those odds are stored the moment they are made and never changed.")}</p>
            <p>{t("A day after launch the lab asks CoinGecko's onchain API for the coin's pools and its minute candles across the first 24 hours, bonding curve and graduated pool together. The peak after minute five decides whether each line was passed.")}</p>
            <p>{t("A coin CoinGecko has no pool for is kept and counted as a failure, so dead coins weigh on the record instead of falling out of it. Launches with fewer than ten buyers at minute five are sampled one in ten and weigh ten.")}</p>
            <p>{t("Grading on someone else's data means a gap or bug in our own stream cannot flatter our own record. The CoinGecko key stays on our server; this page reads only our API.")}</p>
          </Panel>
        </div>
      )}
    </div>
  );
}
