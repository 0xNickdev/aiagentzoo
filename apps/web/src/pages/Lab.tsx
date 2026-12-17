import { useEffect, useMemo, useRef, useState } from "react";
import { NODE_URLS } from "../sim/live";
import { t } from "../i18n";
import { Panel, Tile } from "../components/site/Panel";
import LaunchField, { type FieldCoin } from "../components/lab/LaunchField";
import SegmentedControl from "../components/ui/SegmentedControl";
import Slider from "../components/ui/Slider";
import RollNumber from "../components/site/RollNumber";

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
  aucCrowded?: number | null;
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
  grossPct?: number;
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
  notListed?: number;
  meanWithoutTop1Pct?: number | null;
  /** Every trade bucketed by result (edges in percent), after costs and before. */
  dist?: { edges: number[]; net: number[]; gross: number[] };
  worstGrossPct?: number | null;
  bestGrossPct?: number | null;
  list?: Array<Trade & { launchedAt: number }>;
  byDay?: Array<{ day: string; trades: number; meanPct: number; grossPct: number; winRate: number }>;
}

const pct = (v: number | null | undefined, digits?: number) => {
  if (v == null) return "-";
  const x = v * 100;
  if (x > 0 && x < 0.01) return "<0.01%";
  const d = digits ?? (x === 0 ? 0 : x < 1 ? 2 : x < 10 ? 1 : 0);
  return `${x.toFixed(d)}%`;
};
/** Odds as a reader sees them: a tiny chance is "<0.1%", never a bare 0% that reads like a bug. */
const odds = (v: number) => (v < 0.001 ? "<0.1%" : pct(v));
/** A multiple without false precision: 17x, 4.2x. */
const times = (m: number) => (m >= 10 ? `${Math.round(m)}x` : `${m.toFixed(1)}x`);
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
              role="img"
              aria-label={t("Odds {a} to {b}: {n} coins, said {p}, passed {x}", { a: pct(b.from), b: pct(b.to), n: b.coins.toLocaleString("en-US"), p: pct(b.predicted), x: pct(b.actual) })}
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
          {t("Launches our odds put at {a} to {z} passed {p} of the time, {m} the average launch.", { a: pct(strong.from), z: pct(strong.to), p: pct(strong.actual), m: times(strong.actual / rung.base) })}
        </p>
      )}
      {low && low.coins >= 20 && <p>{t("The {n} launches it gave under {z} passed {p} of the time.", { n: low.coins.toLocaleString("en-US"), z: pct(low.to), p: pct(low.actual) })}</p>}
      {rung.aucCrowded != null && <p>{t("Among only the launches with 10 or more buyers by minute five, the harder test, the AUC is {a}.", { a: rung.aucCrowded.toFixed(2) })}</p>}
      <p className="text-dim">{t("AUC is the chance a launch that passed was ranked above one that did not.")}</p>
    </div>
  );
}

function MissRow({ m }: { m: Miss }) {
  return (
    <a href={`/xray?mint=${m.mint}`} className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 gap-y-0.5 border-b border-line py-2 text-[12.5px] last:border-0 hover:bg-night-raised/40 sm:grid-cols-[minmax(0,1fr)_auto_auto]">
      <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <span className="max-w-full truncate font-medium text-white">${sym(m)}</span>
        {(m.launches ?? 1) > 1 && <span className="shrink-0 rounded-[4px] border border-line-2 px-[5px] text-[11px] leading-4 text-dim tabular-nums">{t("{n} launches", { n: m.launches ?? 1 })}</span>}
        <span className="shrink-0 text-faint tabular-nums">{day(m.at)}</span>
      </span>
      <span className="text-right text-fg-2 tabular-nums">{t("odds {p}", { p: odds(m.p) })}</span>
      <span className="col-span-2 text-dim tabular-nums sm:col-span-1 sm:w-[132px] sm:text-right">{!m.listed ? t("not on CoinGecko") : m.peakUsd == null ? t("no trades after min 5") : t("peak {v}", { v: usd(m.peakUsd) })}</span>
    </a>
  );
}

const ENTRIES = ["5", "6", "10", "20", "60"];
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

interface ScreenResult {
  launches: number;
  withMinuteFive: number;
  withCrowd?: number;
  kept: number;
  keptShare: number;
  lines: Array<{ lineSol: number; kept: number | null; all: number | null }>;
  replay: Backtest & { beforeCosts: { meanPct: number; medianPct: number; winRate: number } | null };
}

const VOLS = [
  { value: "0", label: t("any") },
  { value: "25", label: "25" },
  { value: "100", label: "100" },
  { value: "300", label: "300" },
];

/**
 * The stop typed as a number: the draft is kept while typing ("2" on the way to "25" is not clamped to 10), applied
 * as soon as it is a whole stop in range, and put back in range on Enter or leaving the field.
 */
function StopInput({ stop, onChange }: { stop: number; onChange: (v: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = (raw: string) => {
    const v = Number(raw);
    if (raw.trim() && Number.isFinite(v)) onChange(Math.min(0.9, Math.max(0.1, Math.round(v) / 100)));
    setDraft(null);
  };
  return (
    <label className="flex h-8 shrink-0 items-center rounded-[8px] border border-line-2 bg-night px-2 text-[12.5px] text-white focus-within:border-white/60">
      <span className="text-dim">-</span>
      <input
        type="text"
        inputMode="numeric"
        aria-label={t("Stop loss in percent")}
        value={draft ?? String(Math.round(stop * 100))}
        onChange={(e) => {
          const raw = e.target.value.replace(/[^0-9]/g, "").slice(0, 2);
          setDraft(raw);
          const v = Number(raw);
          if (raw && v >= 10 && v <= 90) onChange(v / 100);
        }}
        onBlur={(e) => commit(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && commit((e.target as HTMLInputElement).value)}
        className="w-6 bg-transparent text-right tabular-nums outline-none"
      />
      <span className="text-dim">%</span>
    </label>
  );
}

/** A filter switch: a quiet bordered button that reads as on (white) or off. */
function Toggle({ on, onChange, children }: { on: boolean; onChange: (v: boolean) => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      onClick={() => onChange(!on)}
      className={`flex w-full items-center justify-between gap-3 rounded-[8px] border px-3 py-2 text-left text-[12.5px] transition-colors focus-visible:outline focus-visible:outline-1 focus-visible:outline-white ${on ? "border-white/70 text-white" : "border-line-2 text-dim hover:text-white"}`}
    >
      <span>{children}</span>
      <span className={`relative h-4 w-7 shrink-0 rounded-full transition-colors ${on ? "bg-white" : "bg-line-2"}`}>
        <span className={`absolute top-0.5 size-3 rounded-full transition-[left] ${on ? "left-[14px] bg-night" : "left-0.5 bg-dim"}`} />
      </span>
    </button>
  );
}

/** The screener's settings in the address bar, so a rule can be shared or bookmarked. */
const QS = ["minP", "minVol", "notAvoid", "noSerial", "noClones", "crowd", "entry", "tp", "stop", "hold", "trail", "costs"] as const;
function initial(): Record<string, string> {
  if (typeof window === "undefined") return {};
  const q = new URLSearchParams(window.location.search);
  return Object.fromEntries(QS.filter((k) => q.has(k)).map((k) => [k, q.get(k)!]));
}

/** Every trade by how it ended: a bar per band, losses left of zero, the count on each bar. */
function Distribution({ dist, net }: { dist: NonNullable<Backtest["dist"]>; net: boolean }) {
  const counts = net ? dist.net : dist.gross;
  const most = Math.max(1, ...counts);
  const band = (i: number) => {
    const a = dist.edges[i]!;
    const b = dist.edges[i + 1];
    return b == null ? `${a}+` : a <= 0 ? `${a}` : `+${a}`;
  };
  return (
    <figure className="mt-4">
      <div className="flex h-[92px] items-end gap-1" role="img" aria-label={t("Trades by result: {list}", { list: counts.map((c, i) => `${band(i)} ${c}`).join(", ") })}>
        {counts.map((c, i) => {
          const loss = dist.edges[i]! < 0;
          return (
            <div key={i} className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1">
              {c > 0 && <span className="text-[11px] tabular-nums text-dim">{c}</span>}
              <div className={`w-full rounded-t-[3px] transition-[height] duration-300 ease-out ${loss ? "bg-danger/70" : "bg-white"}`} style={{ height: `${c ? Math.max(4, (c / most) * 70) : 1}px`, opacity: c ? 1 : 0.25 }} />
            </div>
          );
        })}
      </div>
      <div className="mt-1.5 flex gap-1 border-t border-line pt-1.5">
        {counts.map((_, i) => (
          <span key={i} className="min-w-0 flex-1 text-center text-[11px] tabular-nums text-faint">
            {band(i)}
          </span>
        ))}
      </div>
      <figcaption className="mt-1 text-[11px] text-faint">{t("Trades by result, percent per trade")}</figcaption>
    </figure>
  );
}

function ScreenPanel({ cal, rung, setRung }: { cal: Calibration; rung: string; setRung: (v: string) => void }) {
  const q0 = useMemo(initial, []);
  const [minP, setMinP] = useState(q0.minP != null ? Number(q0.minP) : 0.05);
  const [minVol, setMinVol] = useState(q0.minVol ?? "100");
  const [notAvoid, setNotAvoid] = useState(q0.notAvoid === "1");
  const [noSerial, setNoSerial] = useState(q0.noSerial != null ? q0.noSerial === "1" : true);
  const [noClones, setNoClones] = useState(q0.noClones != null ? q0.noClones === "1" : true);
  const [entry, setEntry] = useState(q0.entry ?? "5");
  const [tp, setTp] = useState(q0.tp ?? TPS[0]!.value);
  const [stop, setStop] = useState(q0.stop != null ? Number(q0.stop) : 0.4);
  const [hold, setHold] = useState(q0.hold ?? "360");
  const [trail, setTrail] = useState(q0.trail ?? "0.15");
  // After costs by default: what a trade actually pays.
  const [costs, setCosts] = useState(q0.costs != null ? q0.costs === "1" : true);
  const [crowd, setCrowd] = useState(q0.crowd === "1");
  // Two starting points: the odds screen, or the crowd signal alone (its own rule, no odds or volume cut on top).
  const preset = (v: string) => {
    const c = v === "crowd";
    setCrowd(c);
    setMinP(c ? 0 : 0.05);
    setMinVol(c ? "0" : "100");
    setNoSerial(!c);
    setNoClones(!c);
    setNotAvoid(false);
    setEntry("5");
  };
  const state: Record<(typeof QS)[number], string> = { minP: String(minP), minVol, notAvoid: notAvoid ? "1" : "0", noSerial: noSerial ? "1" : "0", noClones: noClones ? "1" : "0", crowd: crowd ? "1" : "0", entry, tp, stop: String(stop), hold, trail, costs: costs ? "1" : "0" };
  const query = QS.map((k) => `${k}=${encodeURIComponent(state[k])}`).join("&");
  useEffect(() => {
    const u = new URL(window.location.href);
    for (const k of QS) u.searchParams.set(k, state[k]);
    window.history.replaceState(null, "", u);
  }, [query]); // eslint-disable-line react-hooks/exhaustive-deps
  const url = `${NORTH}/v1/lab/screen?rung=${rung}&minP=${minP}&minVol=${minVol}&notAvoid=${notAvoid ? 1 : 0}&noSerial=${noSerial ? 1 : 0}&noClones=${noClones ? 1 : 0}&crowd=${crowd ? 1 : 0}&entry=${entry}&tp=${encodeURIComponent(tp)}&stop=${stop}&hold=${hold}&trail=${trail}&size=0.5&fee=1.25&tip=0.002`;
  const { data: sc, loading, failed } = useJson<ScreenResult>(url);
  // The full trade list loads only when asked for, and again when the rule changes while it is open.
  const [showAll, setShowAll] = useState(false);
  const all = useJson<ScreenResult>(showAll ? `${url}&list=1` : null);
  // A rule pinned to compare against: its result and a short description of it.
  const [pinned, setPinned] = useState<{ what: string; mean: number; won: number | null; trades: number; costs: boolean } | null>(null);
  const describe = () => `${crowd ? t("crowd signal") : t("odds {p}+", { p: pct(minP, 0) })} · ${t("buy min {m}", { m: entry })} · ${TPS.find((x) => x.value === tp)?.label ?? tp} · ${t("stop -{s}%", { s: Math.round(stop * 100) })}`;
  // What the last change did to the kept count, shown beside the result until the next one.
  const prevKept = useRef<number | null>(null);
  const [delta, setDelta] = useState<number | null>(null);
  useEffect(() => {
    if (!sc) return;
    if (prevKept.current != null && prevKept.current !== sc.kept) setDelta(sc.kept - prevKept.current);
    prevKept.current = sc.kept;
  }, [sc]);
  const rungs = cal.rungs.map((r, i) => ({ value: String(i), label: rungLabel(r.capSol, cal.solUsd) }));
  const line = sc?.lines[Number(rung)];
  const label = rungLabel(cal.rungs[Number(rung)]!.capSol, cal.solUsd);
  const bt = sc?.replay;
  const before = bt?.beforeCosts;
  const shown = bt ? (costs || !before ? { mean: bt.meanPct, median: bt.medianPct, won: bt.winRate, worst: bt.worstPct, best: bt.bestPct } : { mean: before.meanPct, median: before.medianPct, won: before.winRate, worst: bt.worstGrossPct ?? null, best: bt.bestGrossPct ?? null }) : null;
  // On a phone the result sits below the filters: a bar pinned to the bottom keeps it in sight while the panel is.
  const panel = useRef<HTMLDivElement>(null);
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const el = panel.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setInView(Boolean(e?.isIntersecting)), { threshold: 0.05 });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return (
    <div ref={panel} className="lg:col-span-12">
      <Panel title={t("Screener")} meta={t("filters at minute five, graded on CoinGecko candles")} bodyClass="grid gap-0 lg:grid-cols-12">
        <div className="flex flex-col gap-5 border-b border-line p-4 lg:col-span-4 lg:border-b-0 lg:border-r">
          <Field k={t("Start from")}>
            <SegmentedControl
              label={t("Strategy")}
              options={[
                { value: "odds", label: t("Odds screen") },
                { value: "crowd", label: t("Crowd signal") },
              ]}
              value={crowd ? "crowd" : "odds"}
              onChange={preset}
            />
            {crowd && <span className="text-[11.5px] leading-[1.5] text-faint">{t("The crowd signal is its own rule: odds 0%, any volume, nothing left out, bought the minute it fires. Odds screen puts the odds rule back.")}</span>}
          </Field>
          <Field k={t("Line to pass")}>
            <SegmentedControl label={t("Market cap line")} options={rungs} value={rung} onChange={setRung} />
          </Field>
          <Field k={t("Our odds at minute five, at least")} v={pct(minP, 0)}>
            <Slider label={t("Minimum odds")} value={minP} onChange={setMinP} min={0} max={0.5} step={0.01} format={(v) => pct(v, 0)} marks={[0.05, 0.1, 0.25]} />
          </Field>
          <Field k={t("SOL traded by minute five, at least")}>
            <SegmentedControl label={t("Minimum volume")} options={VOLS} value={minVol} onChange={setMinVol} />
          </Field>
          <div className="flex flex-col gap-2">
            <span className="text-[12px] text-dim">{t("Leave out")}</span>
            <Toggle on={noClones} onChange={setNoClones}>{t("tickers launched 5+ times (copy farms)")}</Toggle>
            <Toggle on={noSerial} onChange={setNoSerial}>{t("devs who dumped most of their launches")}</Toggle>
            <Toggle on={notAvoid} onChange={setNotAvoid}>{t("our X-Ray verdict: avoid")}</Toggle>
          </div>
          <div className="flex flex-col gap-5 border-t border-line pt-4">
            <span className="text-[12px] font-medium text-white">{t("How each trade is played")}</span>
            <Field k={t("Buy at minute")}>
              <SegmentedControl label={t("Entry minute")} options={ENTRIES.map((e) => ({ value: e, label: e }))} value={entry} onChange={setEntry} />
            </Field>
            <Field k={t("Take profit: sell half at each step")}>
              <SegmentedControl label={t("Take profit")} options={TPS.map((x) => ({ value: x.value, label: x.label }))} value={tp} onChange={setTp} />
            </Field>
            <Field k={t("Stop loss below entry")}>
              <div className="flex items-center gap-4">
                <Slider className="flex-1" label={t("Stop loss")} value={stop} onChange={setStop} min={0.1} max={0.9} step={0.05} format={(v) => `-${Math.round(v * 100)}%`} marks={[0.2, 0.4, 0.6, 0.8]} />
                <StopInput stop={stop} onChange={setStop} />
              </div>
              <div className="-mt-1 flex justify-end text-[11px] text-faint">
                <span>{t("10 to 90%")}</span>
              </div>
              <span className="text-[11.5px] leading-[1.5] text-faint">{t("Sold where the candle went: a coin that gaps or dumps through the stop in one minute sells below it.")}</span>
            </Field>
            <Field k={t("Trailing stop under the highest price")}>
              <SegmentedControl
                label={t("Trailing stop")}
                options={[
                  { value: "0", label: t("off") },
                  { value: "0.15", label: "15%" },
                  { value: "0.2", label: "20%" },
                  { value: "0.3", label: "30%" },
                ]}
                value={trail}
                onChange={setTrail}
              />
            </Field>
            <Field k={t("Sell the rest after")}>
              <SegmentedControl label={t("Longest hold")} options={HOLDS} value={hold} onChange={setHold} />
            </Field>
          </div>
        </div>
        <div className={`min-w-0 p-4 transition-opacity lg:col-span-8 ${loading ? "opacity-60" : ""}`} aria-busy={loading} aria-live="polite">
          {failed && !sc && <p className="py-10 text-center text-[12.5px] text-faint">{t("The lab did not answer. Try again in a minute.")}</p>}
          {sc && line && (
            <>
              <p className="max-w-[60ch] text-[20px] font-medium leading-[1.35] tracking-[-0.02em] text-white">
                {sc.kept
                  ? t("{k} launches pass these filters. {p} of them passed {c}, against {a} of every launch.", { k: sc.kept.toLocaleString("en-US"), p: pct(line.kept), c: label, a: pct(line.all) })
                  : t("No graded launch passes these filters. Turn off a filter or lower the odds.")}
                {sc.kept > 0 && line.kept != null && line.all ? <span className="text-dim"> {t("{m} the average.", { m: times(line.kept / line.all) })}</span> : null}
              </p>
              {delta != null && delta !== 0 && <p className="mt-1 text-[12px] tabular-nums text-dim">{t("{d} launches with that change", { d: `${delta > 0 ? "+" : "−"}${Math.abs(delta).toLocaleString("en-US")}` })}</p>}

              {bt && bt.trades > 0 && shown && (
                <div className="mt-5">
                  <div className="flex flex-wrap items-center gap-3">
                    <h3 className="text-[13px] font-medium text-white">{t("Trading them")}</h3>
                    <SegmentedControl
                      label={t("Costs")}
                      options={[
                        { value: "1", label: t("after fees, tips + slippage") },
                        { value: "0", label: t("before costs") },
                      ]}
                      value={costs ? "1" : "0"}
                      onChange={(v) => setCosts(v === "1")}
                    />
                    <button
                      type="button"
                      onClick={() => setPinned(pinned ? null : { what: describe(), mean: shown.mean, won: shown.won, trades: bt.trades, costs })}
                      className="ml-auto h-7 rounded-[8px] border border-line-2 px-3 text-[12.5px] text-dim transition-colors hover:text-white focus-visible:outline focus-visible:outline-1 focus-visible:outline-white"
                    >
                      {pinned ? t("Unpin") : t("Pin to compare")}
                    </button>
                  </div>
                  {pinned && (
                    <div className="mt-3 grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 gap-y-1 rounded-[10px] border border-dashed border-line-2 px-3.5 py-2.5 text-[12.5px] sm:grid-cols-[minmax(0,1fr)_auto_auto_auto]">
                      <span className="min-w-0 truncate text-dim" title={pinned.what}>
                        {t("Pinned")}: {pinned.what}
                        {pinned.costs !== costs && <span className="text-faint"> · {pinned.costs ? t("after costs") : t("before costs")}</span>}
                      </span>
                      <span className={`text-right font-medium tabular-nums ${pinned.mean < 0 ? "text-danger" : "text-white"}`}>{signed(pinned.mean)}</span>
                      <span className="hidden text-right tabular-nums text-dim sm:block">{t("won {w}", { w: pinned.won == null ? "-" : `${pinned.won}%` })}</span>
                      <span className="hidden text-right tabular-nums text-dim sm:block">{t("{n} trades", { n: pinned.trades.toLocaleString("en-US") })}</span>
                      <span className="col-span-full text-[12px] tabular-nums text-faint">
                        {t("This rule: {d} a trade against the pinned one", { d: `${shown.mean - pinned.mean >= 0 ? "+" : "−"}${Math.abs(shown.mean - pinned.mean).toFixed(1)} pts` })}
                      </span>
                    </div>
                  )}
                  <div className="mt-3 grid grid-cols-2 overflow-hidden rounded-[10px] border border-line sm:grid-cols-4 [&>*]:border-line [&>*:nth-child(-n+2)]:border-b sm:[&>*:nth-child(-n+2)]:border-b-0 [&>*:not(:last-child)]:sm:border-r [&>*:nth-child(odd)]:border-r">
                    <Tile k={t("Average trade")} v={<RollNumber text={signed(shown.mean)} />} tone={shown.mean < 0 ? "danger" : "fg"} sub={costs && bt.meanWithoutTop1Pct != null ? t("median {m} · without the best 1%: {w}", { m: signed(shown.median), w: signed(bt.meanWithoutTop1Pct) }) : t("median {m}", { m: signed(shown.median) })} />
                    <Tile k={t("Won")} v={<RollNumber text={shown.won == null ? "-" : `${shown.won}%`} />} sub={t("closed above entry")} />
                    <Tile k={t("Trades")} v={<RollNumber text={bt.trades.toLocaleString("en-US")} />} sub={bt.notListed ? t("{l} never listed, counted as stopped · {n} had no market", { l: bt.notListed.toLocaleString("en-US"), n: bt.noMarket ?? 0 }) : t("{n} had no market", { n: bt.noMarket ?? 0 })} />
                    <Tile k={t("Worst / best")} v={<span className="text-[20px]">{`${signed(shown.worst)} / ${signed(shown.best)}`}</span>} sub={t("one trade each")} />
                  </div>
                  {bt.byDay && bt.byDay.length > 1 && (
                    <div className="mt-3">
                      <p className="text-[12px] text-dim">{t("Day by day, by launch day (UTC)")}</p>
                      <div className="mt-1.5 flex flex-wrap gap-2">
                        {bt.byDay.map((d) => {
                          const v = costs ? d.meanPct : d.grossPct;
                          return (
                            <span key={d.day} className="inline-flex items-baseline gap-2 rounded-[8px] border border-line px-2.5 py-1 text-[12.5px] tabular-nums">
                              <span className="text-faint">{day(Date.parse(`${d.day}T00:00:00Z`))}</span>
                              <span className={`font-medium ${v < 0 ? "text-danger" : "text-white"}`}>{signed(v)}</span>
                              <span className="text-faint">{t("{n} trades", { n: d.trades })}</span>
                            </span>
                          );
                        })}
                      </div>
                    </div>
                  )}
                  {bt.dist && <Distribution dist={bt.dist} net={costs} />}
                  <div className="mt-3 border-t border-line">
                    {bt.sample.map((x, i) => (
                      <a key={`${x.mint}${i}`} href={`/xray?mint=${x.mint}`} className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-baseline gap-x-3 border-b border-line py-2 text-[12.5px] last:border-0 hover:bg-night-raised/40 sm:grid-cols-[minmax(0,1fr)_90px_110px_70px_80px]">
                        <span className="truncate font-medium text-white">${sym(x)}</span>
                        <span className="hidden text-right text-fg-2 tabular-nums sm:block">{usd(x.entryUsd)}</span>
                        <span className="hidden text-right text-dim sm:block">{t(x.exit)}</span>
                        <span className="text-right text-dim tabular-nums">{x.heldMin >= 120 ? t("{n} h", { n: Math.round(x.heldMin / 60) }) : t("{n} min", { n: x.heldMin })}</span>
                        <span className={`text-right font-medium tabular-nums ${(costs ? x.pnlPct : (x.grossPct ?? x.pnlPct)) < 0 ? "text-danger" : "text-white"}`}>{signed(costs ? x.pnlPct : (x.grossPct ?? x.pnlPct))}</span>
                      </a>
                    ))}
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px]">
                    <span className="text-faint">{showAll ? t("Every trade, newest launch last.") : t("The five best and five worst trades.")}</span>
                    <button type="button" onClick={() => setShowAll(!showAll)} className="text-dim underline decoration-line-2 underline-offset-4 hover:text-white">
                      {showAll ? t("Hide the full list") : t("Show all {n} trades", { n: bt.trades.toLocaleString("en-US") })}
                    </button>
                    <a href={`${url}&format=csv`} download="zoo-lab-trades.csv" className="text-dim underline decoration-line-2 underline-offset-4 hover:text-white">
                      {t("Download CSV")}
                    </a>
                  </div>
                  {showAll && (
                    <div className="mt-2 max-h-[420px] overflow-y-auto rounded-[10px] border border-line px-3" aria-busy={all.loading}>
                      {all.loading && !all.data && <p className="py-6 text-center text-[12px] text-faint">{t("Reading every trade…")}</p>}
                      {(all.data?.replay.list ?? []).map((x, i) => (
                        <a key={`${x.mint}${i}`} href={`/xray?mint=${x.mint}`} className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-baseline gap-x-3 border-b border-line py-1.5 text-[12px] last:border-0 hover:bg-night-raised/40 sm:grid-cols-[64px_minmax(0,1fr)_90px_110px_70px_80px]">
                          <span className="hidden text-faint tabular-nums sm:block">{day(x.launchedAt)}</span>
                          <span className="truncate text-white">${sym(x)}</span>
                          <span className="hidden text-right text-fg-2 tabular-nums sm:block">{usd(x.entryUsd)}</span>
                          <span className="hidden text-right text-dim sm:block">{t(x.exit)}</span>
                          <span className="text-right text-dim tabular-nums">{x.heldMin >= 120 ? t("{n} h", { n: Math.round(x.heldMin / 60) }) : t("{n} min", { n: x.heldMin })}</span>
                          <span className={`text-right tabular-nums ${(costs ? x.pnlPct : (x.grossPct ?? x.pnlPct)) < 0 ? "text-danger" : "text-white"}`}>{signed(costs ? x.pnlPct : (x.grossPct ?? x.pnlPct))}</span>
                        </a>
                      ))}
                    </div>
                  )}
                </div>
              )}

              <div className="mt-6 overflow-hidden rounded-[10px] border border-line">
                <div className="grid grid-cols-[minmax(0,1fr)_repeat(3,minmax(0,72px))] gap-x-3 px-3.5 py-2 text-[11.5px] text-faint sm:grid-cols-[minmax(0,1fr)_repeat(3,minmax(0,110px))]">
                  <span>{t("reached")}</span>
                  <span className="text-right">{t("these launches")}</span>
                  <span className="text-right">{t("every launch")}</span>
                  <span className="text-right">{t("times more")}</span>
                </div>
                {sc.lines.map((l, i) => (
                  <div key={l.lineSol} className={`grid grid-cols-[minmax(0,1fr)_repeat(3,minmax(0,72px))] gap-x-3 border-t border-line px-3.5 py-2 text-[13px] tabular-nums sm:grid-cols-[minmax(0,1fr)_repeat(3,minmax(0,110px))] ${String(i) === rung ? "bg-night-raised/60" : ""}`}>
                    <span className="text-fg-2">{rungLabel(l.lineSol, cal.solUsd)}</span>
                    <span className="text-right font-medium text-white">{pct(l.kept)}</span>
                    <span className="text-right text-dim">{pct(l.all)}</span>
                    <span className="text-right text-fg-2">{l.kept != null && l.all ? times(l.kept / l.all) : "-"}</span>
                  </div>
                ))}
              </div>
              {crowd && (
                <p className="mt-3 max-w-[72ch] text-[12px] leading-[1.6] text-faint">
                  {t("Crowd signal: at minute five, three or more of the early buyers (0.1 SOL+, first five minutes) have sold 10+ coins in our wallet ledger, and 60% or more of them usually lose. That is active retail money, not snipers and farm wallets selling into it. Curve cap 40 SOL+ at minute five. {n} graded launches carry a crowd read; reads before 3 Dec were computed offline with the same rule and day-old wallet records.", { n: (sc.withCrowd ?? 0).toLocaleString("en-US") })}
                </p>
              )}
              <p className="mt-3 max-w-[72ch] text-[12px] leading-[1.6] text-faint">{t("Each trade buys at the close of the entry minute's candle and sells in steps when a later high reaches a target. A stop sells where the candle went: at the open when it gaps below, at the close when one minute dumps through, at the stop only on a wick that came back. The trailing stop works the same way under the highest price since entry. After costs: a 1.25% fee and a 0.002 SOL tip on each fill, and slippage for 0.5 SOL against the pool's depth. A launch CoinGecko never listed counts as a trade that hit its stop.")}</p>
            </>
          )}
        </div>
      </Panel>
      {bt && shown && inView && (
        <div className="fixed inset-x-3 bottom-3 z-30 flex items-center justify-between gap-3 rounded-[10px] border border-line-2 bg-night-raised/95 px-3.5 py-2.5 text-[12.5px] shadow-[0_8px_24px_rgba(0,0,0,0.5)] backdrop-blur lg:hidden">
          <span className="text-dim">{t("{n} trades", { n: bt.trades.toLocaleString("en-US") })}</span>
          <span className="tabular-nums text-dim">{t("won {w}", { w: shown.won == null ? "-" : `${shown.won}%` })}</span>
          <span className={`font-medium tabular-nums ${shown.mean < 0 ? "text-danger" : "text-white"}`}>{signed(shown.mean)}</span>
        </div>
      )}
    </div>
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
    <div className="lab-page mx-auto max-w-[1440px] px-4 pb-10 pt-8 sm:px-5 sm:pt-12">
      {!cal && !failed && <p className="rounded-[12px] border border-line bg-night-surface py-16 text-center text-[13px] text-faint">{t("Reading the lab…")}</p>}
      {failed && !cal && <p className="rounded-[12px] border border-line bg-night-surface py-16 text-center text-[13px] text-faint">{t("The lab did not answer. Try again in a minute.")}</p>}
      {cal && rung && (
        <div className="grid gap-3 lg:grid-cols-12">
          <header className="mb-6 grid gap-x-10 gap-y-5 lg:col-span-12 lg:grid-cols-12 lg:items-end">
            <h1 className="max-w-[22ch] text-balance text-[32px] font-semibold leading-[1.06] tracking-[-0.04em] text-white sm:text-[44px] lg:col-span-7 lg:text-[52px]">
              {t("{n} launches called. Every miss on the record.", { n: cal.coins.toLocaleString("en-US") })}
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
                [cal.coins.toLocaleString("en-US"), t("Launches graded")],
                [cal.notListed.toLocaleString("en-US"), t("Not on CoinGecko, counted as failed")],
                ...(cal.queued > 0 ? [[cal.queued.toLocaleString("en-US"), t("Waiting for their first day")]] : []),
                [cal.since ? day(cal.since) : "-", t("First launch graded")],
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
              <SegmentedControl label={t("Line for the launch field")} options={options} value={k} onChange={setK} />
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
                <p className="mt-1 max-w-[72ch] text-[12.5px] leading-[1.6] text-dim">
                  {t("Launches our odds put in the top 5% passed {c} {m} as often as the rest: {a} against {b}. Tap or hover a square for the coin, open it in the X-Ray. Launches with fewer than ten buyers at minute five are sampled one in ten and weigh ten.", { c: label, m: times(finding.top / finding.rest), a: pct(finding.top), b: pct(finding.rest) })}
                </p>
              )}
            </div>
          </section>

          <ScreenPanel cal={cal} rung={k} setRung={setK} />

          <Panel title={t("Were the odds right?")} meta={t("one dot per odds band")} className="lg:col-span-7" bodyClass="p-3">
            <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-2 px-1">
              <span className="text-[12px] text-dim">{t("Chance to pass")}</span>
              <SegmentedControl label={t("Chance to pass")} options={options} value={k} onChange={setK} />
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


          <Panel title={t("How the lab works")} className="lg:col-span-12" bodyClass="grid gap-x-8 gap-y-3 p-4 text-[12.5px] leading-[1.6] text-fg-2 md:grid-cols-2 xl:grid-cols-3 [&>*]:min-w-0">
            <p>{t("Our stream reads every launch and trade on pump.fun, PumpSwap, Raydium LaunchLab, Meteora and Raydium. The odds cover pump.fun launches, the models were fitted on its bonding curve: at minute five each one gets a chance to pass four market caps, stored the moment it is made and never changed.")}</p>
            <p>{t("A day after launch the lab asks CoinGecko's onchain API for the coin's pools and its minute candles across the first 24 hours, bonding curve and graduated pool together. The peak after minute five decides whether each line was passed.")}</p>
            <p>{t("A coin CoinGecko has no pool for is kept and counted as a failure, so dead coins weigh on the record instead of falling out of it. Launches with fewer than ten buyers at minute five are sampled one in ten and weigh ten.")}</p>
            <p>{t("Grading on someone else's data means a gap or bug in our own stream cannot flatter our own record. The CoinGecko key stays on our server; this page reads only our API.")}</p>
            <p>{t("The screener reads what our stream saw at minute five (the volume traded, our verdict, the dev's record) and the ticker's copies among graded launches, then grades the launches it keeps on the same candles.")}</p>
            <div>
              <p>{t("Check our numbers with your own CoinGecko key: it re-reads a random sample of graded launches and compares every peak with ours.")}</p>
              <code className="mt-2 block overflow-x-auto whitespace-nowrap rounded-[6px] border border-line bg-night px-3 py-2 font-mono text-[12px] text-fg-3">COINGECKO_API_KEY=… npm run lab:verify -w @aiagentzoo/node</code>
              <a href="https://github.com/0xNickdev/aiagentzoo#check-our-numbers-with-your-own-key-two-minutes" target="_blank" rel="noopener noreferrer" className="mt-2 inline-block text-dim underline decoration-line-2 underline-offset-4 hover:text-white">
                {t("How to run it")}
              </a>
            </div>
          </Panel>
        </div>
      )}
    </div>
  );
}
