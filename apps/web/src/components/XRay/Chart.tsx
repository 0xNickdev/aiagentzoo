import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { type Trade, trades } from "./liveTrades";
import {
  CandlestickSeries,
  ColorType,
  createChart,
  CrosshairMode,
  LineStyle,
  type IChartApi,
  type ISeriesApi,
  type ISeriesPrimitive,
  type IPrimitivePaneRenderer,
  type IPrimitivePaneView,
  type SeriesAttachedParameter,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts";
import type { CanvasRenderingTarget2D } from "fancy-canvas";
import { chainOf, unitOf } from "../../chain";
import { t } from "../../i18n";
import { picOf } from "../home/live";
import { ageOf, NORTH, venueLabel } from "./shared";
import { type Market, pctMove } from "./Market";
import type { XRayReport } from "./types";

/**
 * The price since launch, in market cap, with what the zoo knows drawn on it: when the launch was bundled, when the
 * first-second wallets left, when the dev sold, when callers posted. Candles from GeckoTerminal for now (the node's
 * own candles come next); events from the report and the pool's recent trades.
 */

type Kind = "launch" | "bundle" | "snipers" | "dev" | "call" | "radar" | "farm";
interface Ev {
  time: UTCTimestamp;
  kind: Kind;
  label: string;
}
interface Candle {
  time: UTCTimestamp;
  open: number;
  high: number;
  low: number;
  close: number;
}

const C = { fg2: "#e6e9e7", fg3: "#aab2ad", fg4: "#7d8681", line: "#18201c", line2: "#232c27", surface: "#080b0a", danger: "#ff5a4f", warn: "#e8a23a", lit: "#ffffff" };
const TONE: Record<Kind, string> = { launch: C.fg2, bundle: C.warn, snipers: C.warn, dev: C.danger, call: C.fg2, radar: C.lit, farm: C.danger };

/**
 * The zoo's own glyphs, drawn on a 16-unit grid with a 1.5 stroke like Geist's: a marker reads as part of the chart,
 * not an emoji. Each is a list of SVG path strings, stroked; `fill` paths are filled.
 */
const GLYPH: Record<Kind, { stroke: string[]; fill?: string[] }> = {
  // A seed breaking ground: the launch.
  launch: { stroke: ["M8 13V6", "M8 8.5C8 6 6.5 4.5 4 4.5C4 7 5.5 8.5 8 8.5Z", "M8 7.5C8 5 9.5 3.5 12 3.5C12 6 10.5 7.5 8 7.5Z", "M4.5 13H11.5"] },
  // Three blocks tied in one transaction: a bundle.
  bundle: { stroke: ["M3 5.5H7V9.5H3Z", "M9 5.5H13V9.5H9Z", "M6 9.5V12H10V9.5", "M5 3.5H11"] },
  // A crosshair: the first-second wallets.
  snipers: { stroke: ["M8 3.5A4.5 4.5 0 1 1 7.99 3.5", "M8 1.5V4.5", "M8 11.5V14.5", "M1.5 8H4.5", "M11.5 8H14.5"], fill: ["M8 6.8A1.2 1.2 0 1 1 7.99 6.8Z"] },
  // An arrow leaving a bar: the dev selling.
  dev: { stroke: ["M3 13.5H13", "M8 10.5V2.5", "M5 5.5L8 2.5L11 5.5"] },
  // A sweep from a dot: the runner radar fired.
  radar: { stroke: ["M8 13.5A5.5 5.5 0 0 1 2.5 8", "M8 10.5A2.5 2.5 0 0 1 5.5 8", "M8 8L12.5 3.5"], fill: ["M8 6.9A1.1 1.1 0 1 1 7.99 6.9Z"] },
  // One root splitting into many: buyers paid from one wallet.
  farm: { stroke: ["M8 2.5V6.5", "M8 6.5L3.5 12", "M8 6.5L8 12.5", "M8 6.5L12.5 12"], fill: ["M8 1.4A1.3 1.3 0 1 1 7.99 1.4Z"] },
  // A small speech mark: a caller posted.
  call: { stroke: ["M3 4.5H13V10.5H8L5 13V10.5H3Z", "M6 7.5H10"] },
};
const paths = new Map<string, Path2D>();
const path = (d: string) => {
  let p = paths.get(d);
  if (!p) paths.set(d, (p = new Path2D(d)));
  return p;
};

const SIZE = 18; // css px of a marker, glyph inside
const GAP = 10; // css px above the candle's high

interface Placed {
  ev: Ev;
  x: number;
  y: number;
}

/** Draws the event glyphs over the candles; keeps where each landed for the hover. */
class EventsPrimitive implements ISeriesPrimitive<Time> {
  evs: Ev[] = [];
  placed: Placed[] = [];
  hot: Ev | null = null;
  private p: SeriesAttachedParameter<Time> | null = null;
  private highAt = new Map<number, number>();
  private readonly view: IPrimitivePaneView;
  constructor() {
    const self = this;
    const renderer: IPrimitivePaneRenderer = {
      draw(target: CanvasRenderingTarget2D) {
        self.draw(target);
      },
    };
    this.view = { renderer: () => renderer, zOrder: () => "top" };
  }
  attached(p: SeriesAttachedParameter<Time>) {
    this.p = p;
  }
  detached() {
    this.p = null;
  }
  paneViews() {
    return [this.view];
  }
  set(evs: Ev[], candles: Candle[]) {
    this.evs = evs;
    this.highAt = new Map(candles.map((c) => [c.time as number, c.high]));
    this.p?.requestUpdate();
  }
  setHot(ev: Ev | null) {
    if (this.hot === ev) return;
    this.hot = ev;
    this.p?.requestUpdate();
  }
  /** The candle an event sits on: the last one at or before it. */
  private candleAt(time: number): number | null {
    let best: number | null = null;
    for (const k of this.highAt.keys()) if (k <= time && (best === null || k > best)) best = k;
    return best ?? (this.highAt.size ? Math.min(...this.highAt.keys()) : null);
  }
  private draw(target: CanvasRenderingTarget2D) {
    const p = this.p;
    if (!p) return;
    const series = p.series as ISeriesApi<"Candlestick">;
    const ts = p.chart.timeScale();
    const placed: Placed[] = [];
    // Events on the same candle stack upward instead of covering each other.
    const stack = new Map<number, number>();
    for (const ev of this.evs) {
      const at = this.candleAt(ev.time);
      if (at === null) continue;
      const x = ts.timeToCoordinate(at as UTCTimestamp);
      const yHigh = series.priceToCoordinate(this.highAt.get(at)!);
      if (x === null || yHigh === null) continue;
      const k = stack.get(at) ?? 0;
      stack.set(at, k + 1);
      placed.push({ ev, x, y: Math.max(SIZE / 2 + 2, yHigh - GAP - SIZE / 2 - k * (SIZE + 4)) });
    }
    this.placed = placed;
    target.useBitmapCoordinateSpace(({ context: ctx, horizontalPixelRatio: hr, verticalPixelRatio: vr }) => {
      for (const { ev, x, y } of placed) {
        const hot = this.hot === ev;
        const cx = x * hr;
        const cy = y * vr;
        const r = (SIZE / 2) * hr;
        // A tick from the marker down to the candle.
        ctx.strokeStyle = C.line2;
        ctx.lineWidth = hr;
        ctx.beginPath();
        ctx.moveTo(cx, cy + r);
        ctx.lineTo(cx, cy + r + (GAP - 4) * vr);
        ctx.stroke();
        // The disc: surface fill, a hairline in the event's tone.
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.fillStyle = hot ? TONE[ev.kind] : C.surface;
        ctx.fill();
        ctx.strokeStyle = TONE[ev.kind];
        ctx.lineWidth = 1.25 * hr;
        ctx.stroke();
        // The glyph, scaled from its 16-unit grid into the disc.
        const g = GLYPH[ev.kind];
        const s = ((SIZE - 6) / 16) * hr;
        ctx.save();
        ctx.translate(cx - 8 * s, cy - 8 * s);
        ctx.scale(s, s);
        ctx.strokeStyle = hot ? C.surface : TONE[ev.kind];
        ctx.fillStyle = hot ? C.surface : TONE[ev.kind];
        ctx.lineWidth = 1.5;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        for (const d of g.stroke) ctx.stroke(path(d));
        for (const d of g.fill ?? []) ctx.fill(path(d));
        ctx.restore();
      }
    });
  }
}

// Through our node (cached, one client to their rate limit); VITE_GT_BASE points it elsewhere for a local preview.
const GT = (import.meta.env.VITE_GT_BASE as string | undefined) ?? (NORTH ? `${NORTH}/v1/chain/gt` : "https://api.geckoterminal.com/api/v2");
const NET: Record<string, string> = { solana: "solana", bsc: "bsc", base: "base" };

async function gt<T>(path: string, signal: AbortSignal): Promise<T | null> {
  const r = await fetch(`${GT}${path}`, { headers: { accept: "application/json" }, signal }).catch(() => null);
  return r && r.ok ? ((await r.json()) as T) : null;
}

interface Loaded {
  candles: Candle[];
  /** The creator's sells in the pool's recent trades: time and USD. */
  devSells: Array<{ time: UTCTimestamp; usd: number }>;
  tf: "1m" | "5m";
  /** Coarser outside candles for a coin older than the 1,000 minutes the API gives: 15-minute (10 days) and hourly. */
  coarse?: { m15: Candle[]; h1: Candle[] };
  /** Our node's own minutes alone (no outside ones), laid over the coarse candles. */
  own?: Candle[];
}

/** Which pools a coin trades in and its supply: read once per coin, the candles are what refresh. */
const meta = new Map<string, Promise<{ pools: string[]; supply: number } | null>>();
function metaOf(net: string, mint: string, signal: AbortSignal) {
  const k = `${net}:${mint}`;
  let m = meta.get(k);
  if (!m) {
    m = Promise.all([
      gt<{ data: Array<{ attributes: { address: string; reserve_in_usd?: string } }> }>(`/networks/${net}/tokens/${mint}/pools?page=1`, signal),
      gt<{ data: { attributes: { total_supply?: string; decimals?: number } } }>(`/networks/${net}/tokens/${mint}`, signal),
    ]).then(([pools, tok]) => {
      // A pump.fun coin has two: its bonding curve and the pool it graduated to; both, so the chart starts at launch.
      const list = [...(pools?.data ?? [])].sort((a, b) => Number(b.attributes.reserve_in_usd ?? 0) - Number(a.attributes.reserve_in_usd ?? 0)).slice(0, 2).map((p) => p.attributes.address);
      if (!list.length) return null;
      const a = tok?.data.attributes;
      return { pools: list, supply: a?.total_supply ? Number(a.total_supply) / 10 ** (a.decimals ?? 0) : 1e9 };
    });
    m.then((v) => v ?? meta.delete(k)).catch(() => meta.delete(k));
    meta.set(k, m);
  }
  return m;
}

type Ohlcv = { data: { attributes: { ohlcv_list: Array<[number, number, number, number, number, number]> } } };
type Trades = { data: Array<{ attributes: { kind: string; tx_from_address: string; block_timestamp: string; volume_in_usd: string } }> };

/** Candles in market cap across the coin's pools (curve, then its pool), and the dev's sells among their recent trades. */
async function load(mint: string, chain: string, creator: string | null, signal: AbortSignal, withTrades: boolean, ageSec = 0): Promise<Loaded | null> {
  const net = NET[chain];
  if (!net) return null;
  const m = await metaOf(net, mint, signal);
  if (!m) return null;
  const q = (pool: string, frame: "minute" | "hour", agg: number) => gt<Ohlcv>(`/networks/${net}/pools/${pool}/ohlcv/${frame}?aggregate=${agg}&limit=1000&currency=usd&token=base`, signal);
  // The API gives 1,000 candles: minutes cover the last ~16 hours, so an older coin also gets 15-minute and hourly ones.
  const old = ageSec > 15 * 3600;
  const [mins, m15s, h1s, trades] = await Promise.all([
    Promise.all(m.pools.map((p) => q(p, "minute", 1))),
    old ? Promise.all(m.pools.map((p) => q(p, "minute", 15))) : Promise.resolve([]),
    old ? Promise.all(m.pools.map((p) => q(p, "hour", 1))) : Promise.resolve([]),
    withTrades && creator ? Promise.all(m.pools.map((pool) => gt<Trades>(`/networks/${net}/pools/${pool}/trades`, signal))) : Promise.resolve([]),
  ]);
  // One candle per time: where two pools traded the same span (the graduation), the busier wins.
  const merge = (reads: Array<Ohlcv | null>): Candle[] => {
    const by = new Map<number, Candle & { v: number }>();
    for (const r of reads) {
      for (const [ts, o, h, l, c, v] of r?.data.attributes.ohlcv_list ?? []) {
        const had = by.get(ts);
        if (!had || v > had.v) by.set(ts, { time: ts as UTCTimestamp, open: o * m.supply, high: h * m.supply, low: l * m.supply, close: c * m.supply, v });
      }
    }
    return [...by.values()].sort((x, y) => x.time - y.time).map(({ v: _v, ...c }) => c);
  };
  const candles = merge(mins);
  const coarse = old ? { m15: merge(m15s), h1: merge(h1s) } : undefined;
  if (!candles.length && !coarse?.m15.length) return null;
  const devSells = (trades as Array<Trades | null>)
    .flatMap((t0) => t0?.data ?? [])
    .filter((x) => x.attributes.kind === "sell" && x.attributes.tx_from_address === creator)
    .map((x) => ({ time: Math.floor(Date.parse(x.attributes.block_timestamp) / 1000) as UTCTimestamp, usd: Number(x.attributes.volume_in_usd) }));
  return { candles, devSells, tf: "1m", ...(coarse ? { coarse } : {}) };
}

const usd = (v: number) => (v < 0 ? "" : v >= 1e6 ? `$${(v / 1e6).toFixed(2)}M` : v >= 1e3 ? `$${(v / 1e3).toFixed(1)}K` : `$${v.toFixed(0)}`);
const secs = (ms: number) => Math.floor(ms / 1000) as UTCTimestamp;

/** What the report says happened, with times. */
function eventsOf(r: XRayReport, devSells: Loaded["devSells"]): Ev[] {
  const out: Ev[] = [];
  const born = secs(r.createdAt);
  out.push({ time: born, kind: "launch", label: t("Launched") });
  const f = r.check.facts;
  if (f?.bundleWallets) out.push({ time: born, kind: "bundle", label: t("Bundled at launch: {n} wallets, {p}% of supply", { n: f.bundleWallets, p: Math.round(f.bundleSharePct ?? 0) }) });
  // The first-second wallets: the moment half of those who left had left.
  const exits = r.early.filter((e) => e.afterSec <= 5 && e.exitSec !== null).map((e) => e.exitSec!).sort((a, b) => a - b);
  if (exits.length >= 3) {
    const mid = exits[Math.floor(exits.length / 2)]!;
    out.push({ time: (born + mid) as UTCTimestamp, kind: "snipers", label: t("{n} first-second wallets had sold out by here", { n: Math.ceil(exits.length / 2) }) });
  }
  // The dev's sell: when they went past half (else their first sale), from the chain; the pool's recent trades
  // only when the report has no time for it.
  const ds = f?.devSell;
  const sec = ds?.mainSec ?? ds?.firstSec ?? null;
  if (sec !== null && sec !== undefined) {
    const sold = f?.creatorSoldPct;
    const sol = ds?.solOut;
    out.push({ time: (born + sec) as UTCTimestamp, kind: "dev", label: sold != null ? t("Dev sold {p}%{s}", { p: Math.round(sold), s: sol ? t(", took {n} SOL", { n: sol.toFixed(1) }) : "" }) : t("Dev sold") });
  } else if (devSells.length) {
    const sorted = [...devSells].sort((a, b) => a.time - b.time);
    const total = sorted.reduce((x, y) => x + y.usd, 0);
    out.push({ time: sorted[0]!.time, kind: "dev", label: t("Dev sold: {u} in {n} sells", { u: usd(total), n: sorted.length }) });
  }
  for (const m of (r.mentions ?? []).slice(0, 4)) out.push({ time: secs(m.postAt), kind: "call", label: t("@{h} posted it", { h: m.handle }) });
  return out.sort((a, b) => a.time - b.time);
}

/**
 * The coin's chart with its numbers. `head`, when given, is where the coin's name and numbers go: a strip the page puts
 * above both of its columns. They stay rendered here, where the live cap and the candles are.
 */
export function Terminal({ r, market, span = "x-s8", head = null }: { r: XRayReport; market: Market | null; span?: string; head?: HTMLElement | null }) {
  const [tf, setTf] = useState<Tf | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const tip = useRef<HTMLDivElement>(null);
  const [data, setData] = useState<Loaded | null | undefined>(undefined);
  // The cap of the last trade the stream pushed, in USD, and whether the chart is live from our own node.
  const [liveCap, setLiveCap] = useState<number | null>(null);
  const [isLive, setIsLive] = useState(false);
  const minutes = useRef<Candle[]>([]);
  const tfRef = useRef<Tf>("1m");
  const chain = chainOf(r.mint);
  useEffect(() => {
    const ac = new AbortController();
    setData(undefined);
    setLiveCap(null);
    setIsLive(false);
    trades.reset(r.mint);
    minutes.current = [];
    // Two sources: our node's own candles from every trade the stream sees, pushed live; GeckoTerminal only for the
    // minutes before the node held the coin (a restart, an older coin) and for coins off our launchpads.
    let own: Candle[] | null = null;
    let gt: Candle[] = [];
    let gtSells: Loaded["devSells"] = [];
    let gtCoarse: Loaded["coarse"];
    let gtState: "no" | "reading" | "done" = "no";
    let rate = 0;
    const publish = () => {
      // Our minutes win; outside ones fill only the minutes we have none for (before we held the coin, or a gap left
      // by a restart). Minutes without a trade have no candle on either side, so a quiet coin is not padded.
      const mine = new Set((own ?? []).map((c) => c.time as number));
      const merged = [...gt.filter((c) => !mine.has(c.time)), ...(own ?? [])].sort((a, b) => a.time - b.time);
      if (!merged.length && !gtCoarse?.m15.length) {
        if (gtState === "done" && own === null) setData(null);
        return;
      }
      minutes.current = merged;
      setData({ candles: merged, devSells: gtSells, tf: "1m", ...(gtCoarse ? { coarse: gtCoarse } : {}), own: own ?? [] });
    };
    const readGt = (withTrades: boolean) => {
      if (gtState === "reading") return;
      gtState = "reading";
      load(r.mint, chain, r.creator ?? null, ac.signal, withTrades, (Date.now() - r.createdAt) / 1000)
        .then((d) => {
          gt = d?.candles ?? gt;
          gtCoarse = d?.coarse ?? gtCoarse;
          if (d && withTrades) gtSells = d.devSells;
        })
        .catch(() => {})
        .finally(() => {
          gtState = "done";
          publish();
        });
    };
    // The pool's recent trades are read only for the dev's sell time, and only when the report has none.
    const ds = r.check.facts?.devSell;
    const needSells = (ds?.mainSec ?? ds?.firstSec) == null && (r.check.facts?.creatorSoldPct ?? 0) > 0;
    let es: EventSource | null = null;
    if (chain === "solana" && NORTH && typeof EventSource !== "undefined") {
      es = new EventSource(`${NORTH}/v1/chain/live/${r.mint}`);
      es.addEventListener("bars", (e) => {
        const b = JSON.parse((e as MessageEvent).data) as { solUsd: number | null; bars: Array<[number, number, number, number, number, number]> };
        rate = b.solUsd ?? rate;
        if (!rate) {
          es?.close();
          readGt(needSells);
          return;
        }
        own = b.bars.map(([time, o, h, l, c]) => ({ time: time as UTCTimestamp, open: o * rate, high: h * rate, low: l * rate, close: c * rate }));
        setIsLive(true);
        const last = own[own.length - 1];
        if (last) setLiveCap(last.close);
        // The node's candles start after the launch (a restart, a coin adopted late): the minutes before come from outside.
        // A gap of more than five minutes inside them may be a restart, not a quiet coin: the outside source fills it.
        const gap = own.some((c, i) => i > 0 && c.time - own![i - 1]!.time > 300);
        if ((!own.length || own[0]!.time > Math.floor(r.createdAt / 1000) + 120 || gap || Date.now() - r.createdAt > 15 * 3_600_000) && gtState === "no") readGt(needSells);
        publish();
      });
      // The trades tab's rows ride on this same stream.
      es.addEventListener("trades", (e) => {
        const p = JSON.parse((e as MessageEvent).data) as { first?: boolean; trades: Trade[] };
        if (p.first) trades.first(r.mint, p.trades, rate || null);
        else trades.add(r.mint, p.trades);
      });
      es.addEventListener("t", (e) => {
        const p = JSON.parse((e as MessageEvent).data) as { ts: number; cap: number; sol: number };
        if (!rate) return;
        const cap = p.cap * rate;
        const m = (Math.floor(p.ts / 60_000) * 60) as UTCTimestamp;
        const list = minutes.current;
        const lastBar = list[list.length - 1];
        if (lastBar && lastBar.time === m) {
          lastBar.high = Math.max(lastBar.high, cap);
          lastBar.low = Math.min(lastBar.low, cap);
          lastBar.close = cap;
        } else if (!lastBar || m > lastBar.time) {
          const open = lastBar?.close ?? cap;
          list.push({ time: m, open, high: Math.max(open, cap), low: Math.min(open, cap), close: cap });
        }
        // The bar on screen is the interval's: rolled up from the minutes inside it, then drawn in place.
        const sec = TF_SEC[tfRef.current];
        const start = Math.floor(m / sec) * sec;
        const inside = list.filter((c) => c.time >= start);
        const h = chart.current;
        if (h && inside.length) {
          const bar: Candle = { time: start as UTCTimestamp, open: inside[0]!.open, high: Math.max(...inside.map((c) => c.high)), low: Math.min(...inside.map((c) => c.low)), close: cap };
          try {
            h.s.update(bar);
          } catch {
            /* an out-of-order bar: the next full set redraws it */
          }
        }
        setLiveCap(cap);
      });
      es.onerror = () => {
        // Refused before any candles (a coin the node does not hold): the outside source instead. After candles the
        // browser reconnects by itself and the node sends the candles again, so nothing is missed.
        if (own === null) {
          es?.close();
          readGt(needSells);
        }
      };
    } else readGt(needSells);
    // Not live: the outside candles again every minute while the tab is open.
    const iv = setInterval(() => {
      if (own !== null || document.visibilityState !== "visible") return;
      gtState = "no";
      readGt(false);
    }, 60_000);
    return () => {
      ac.abort();
      es?.close();
      clearInterval(iv);
      trades.reset(null);
    };
  }, [r.mint, chain, r.creator, r.createdAt]);
  // The runner radar's word on this coin, when it had one: where it fired goes on the chart.
  const [radarEv, setRadarEv] = useState<Ev[]>([]);
  useEffect(() => {
    setRadarEv([]);
    if (!NORTH) return;
    let live = true;
    fetch(`${NORTH}/v1/radar`)
      .then((x) => (x.ok ? x.json() : null))
      .then((j: { signals?: Array<{ mint: string; at: number; confirmedAt?: number; stage?: string; capAtSignal: number; stops?: Array<{ key: string; line: string }> }>; solUsd?: number } | null) => {
        const sg = j?.signals?.find((x) => x.mint === r.mint);
        if (!live || !sg) return;
        const out: Ev[] = [];
        const at = Math.floor((sg.confirmedAt ?? sg.at) / 1000) as UTCTimestamp;
        if (sg.stage === "confirmed") out.push({ time: at, kind: "radar", label: t("Runner radar confirmed it here, {c} cap", { c: j?.solUsd ? usd(sg.capAtSignal * j.solUsd) : `${Math.round(sg.capAtSignal)} SOL` }) });
        const farm = sg.stops?.find((x) => x.key === "farm");
        if (farm) out.push({ time: at, kind: "farm", label: t("Radar stopped it: {l}", { l: farm.line }) });
        setRadarEv(out);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [r.mint]);
  const evs = useMemo(() => (data ? [...eventsOf(r, data.devSells), ...radarEv].sort((a, b) => a.time - b.time) : []), [r, data, radarEv]);
  // The interval: the reader's pick, else minutes while the history fits in a screenful, five-minute past that.
  // Default: minutes for a young coin, 15-minute candles past a day, hourly past five days.
  const ageH = (Date.now() - r.createdAt) / 3_600_000;
  const shownTf: Tf = tf ?? (ageH > 120 ? "1h" : ageH > 16 ? "15m" : "1m");
  tfRef.current = shownTf;
  const candles = useMemo(() => {
    if (!data) return [];
    const sec = TF_SEC[shownTf];
    // 15-minute and hourly: the outside coarse candles over the whole life (no holes between the launch day and the
    // last 16 hours), our own stream's candles laid over them wherever we have any, so the live end is ours.
    const coarse = shownTf === "1h" ? (data.coarse?.h1.length ? data.coarse.h1 : bucket(data.coarse?.m15 ?? [], 3600)) : shownTf === "15m" ? (data.coarse?.m15 ?? []) : [];
    if (!coarse.length) return bucket(data.candles, sec);
    const by = new Map<number, Candle>(coarse.map((c) => [c.time as number, c]));
    for (const c of bucket(data.own ?? [], sec)) by.set(c.time as number, c);
    return [...by.values()].sort((a, b) => a.time - b.time);
  }, [data, shownTf]);
  const fit = useRef<(() => void) | null>(null);
  const chart = useRef<{ c: IChartApi; s: ISeriesApi<"Candlestick">; e: EventsPrimitive } | null>(null);

  useEffect(() => {
    const el = box.current;
    if (!el || !data) return;
    const c = createChart(el, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: "transparent" }, textColor: C.fg4, fontFamily: "Geist Mono, ui-monospace, monospace", fontSize: 11, attributionLogo: false },
      grid: { vertLines: { visible: false }, horzLines: { color: C.line, style: LineStyle.Solid } },
      rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.22, bottom: 0.08 } },
      timeScale: { borderVisible: false, timeVisible: true, secondsVisible: false, rightOffset: 4, barSpacing: 7, minBarSpacing: 1, fixLeftEdge: false },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: C.line2, width: 1, style: LineStyle.Solid, labelBackgroundColor: "#0e1311" },
        horzLine: { color: C.line2, width: 1, style: LineStyle.Dashed, labelBackgroundColor: "#0e1311" },
      },
      // Under $10K the scale needs whole dollars: rounded to $1.8K, a narrow range printed the same label four times.
      localization: { priceFormatter: (v: number) => (Math.abs(v) < 10_000 ? "$" + Math.round(v).toLocaleString("en-US") : usd(v)) },
      // Dragging the price scale stretches the chart up and down (double-click it to fit again), like any terminal.
      handleScale: { axisPressedMouseMove: { time: true, price: true }, axisDoubleClickReset: { time: true, price: true } },
    });
    const s = c.addSeries(CandlestickSeries, {
      upColor: C.fg2,
      downColor: "transparent",
      borderUpColor: C.fg2,
      borderDownColor: C.fg4,
      wickUpColor: C.fg3,
      wickDownColor: C.fg4,
      priceLineColor: C.fg4,
      priceLineStyle: LineStyle.Dotted,
      priceFormat: { type: "custom", formatter: usd, minMove: 1 },
      // A market cap is never below zero: the scale stops at it instead of padding into negatives.
      autoscaleInfoProvider: (base: () => { priceRange: { minValue: number; maxValue: number } } | null) => {
        const r = base();
        if (r) r.priceRange.minValue = Math.max(0, r.priceRange.minValue);
        return r;
      },
    });
    const e = new EventsPrimitive();
    s.attachPrimitive(e);
    chart.current = { c, s, e };
    // The whole history from the launch candle: set by logical range, which fitContent missed after a late resize.
    const fitAll = () => {
      const d = s.data() as Candle[];
      const n = d.length;
      if (!n) return;
      // A coin that fell to under a fifth of its peak opens on its life: launch to a while after the peak, the flat
      // tail one drag away. Anything still alive opens on its whole history.
      let peak = 0;
      for (let i = 1; i < n; i++) if (d[i]!.high > d[peak]!.high) peak = i;
      // Only a coin under a day old: an older one opens on its whole history up to now.
      const dead = d[n - 1]!.close < d[peak]!.high * 0.2 && d[n - 1]!.time - d[0]!.time < 86_400;
      const to = dead ? Math.min(n - 1, Math.max(peak + 24, 40)) : n - 1;
      c.timeScale().setVisibleLogicalRange({ from: -3, to: to + 3 });
    };
    fit.current = fitAll;
    // Whenever the box changes size, the whole history is fitted again, until the reader zooms or drags themselves.
    let touched = false;
    const touch = () => {
      touched = true;
    };
    el.addEventListener("wheel", touch, { passive: true });
    el.addEventListener("pointerdown", touch);
    const ro = new ResizeObserver(() => {
      if (!touched) requestAnimationFrame(() => fitAll());
    });
    ro.observe(el);
    // Hover: the marker under the pointer lights up and says what it was.
    c.subscribeCrosshairMove((p) => {
      const t0 = tip.current;
      if (!t0) return;
      const pt = p.point;
      const near = pt ? e.placed.find((m) => Math.abs(m.x - pt.x) <= SIZE / 2 + 2 && Math.abs(m.y - pt.y) <= SIZE / 2 + 2) : undefined;
      e.setHot(near?.ev ?? null);
      if (!near) {
        t0.style.opacity = "0";
        return;
      }
      t0.textContent = near.ev.label;
      t0.style.opacity = "1";
      const w = el.clientWidth;
      t0.style.left = `${Math.min(Math.max(near.x, 90), w - 90)}px`;
      t0.style.top = `${Math.max(0, near.y - SIZE - 18)}px`;
    });
    return () => {
      ro.disconnect();
      el.removeEventListener("wheel", touch);
      el.removeEventListener("pointerdown", touch);
      chart.current = null;
      c.remove();
    };
  }, [data === undefined || data === null]);

  useEffect(() => {
    const h = chart.current;
    if (!h || !data) return;
    h.s.setData(candles);
    h.e.set(evs, candles);
    // Fitted once the box has its real width (autoSize sizes it a frame later), so the launch is never cut off.
    fit.current?.();
    const raf = requestAnimationFrame(() => fit.current?.());
    const late = setTimeout(() => fit.current?.(), 120);
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(late);
    };
  }, [data === undefined || data === null, candles.length, evs.length, shownTf]);
  useEffect(() => {
    const h = chart.current;
    if (!h || !data) return;
    h.s.setData(candles);
    h.e.set(evs, candles);
  }, [candles, evs]);

  const last = candles[candles.length - 1];
  const first = candles[0];
  const sinceLaunch = last && first ? (liveCap ?? last.close) / first.open - 1 : null;
  const f = r.check.facts;
  const symbol = r.symbol.replace(/^\$/, "") || "token";
  const pic = picOf(r.mint, undefined, f?.venue);
  const venue = r.pool ? "PumpSwap" : venueLabel(f);
  // The live trade's cap first (our stream, a second behind the chain), else DexScreener's, else the last candle.
  const cap = liveCap ?? market?.mcapUsd ?? last?.close ?? null;
  // DexScreener leaves a window out when nothing traded in it on its side: the move is then read off our own candles,
  // from the last close at or before the window's start to the cap now. No candle that old: unknown.
  const moveOver = (sec: number): number | null => {
    const cur = liveCap ?? data?.candles[data.candles.length - 1]?.close;
    if (cur == null) return null;
    const start = Date.now() / 1000 - sec;
    let ref: Candle | undefined;
    // Minute candles, whatever interval the chart shows: a coarse candle would hold the window's start inside it.
    for (const c of data?.candles ?? []) if ((c.time as number) <= start) ref = c;
    return ref && ref.close > 0 ? cur / ref.close - 1 : null;
  };
  const moves: Array<[string, number | null | undefined]> = [["5m", market?.m5 ?? moveOver(300)], ["1h", market?.h1 ?? moveOver(3600)], ["24h", market?.h24]];
  // Small balances keep their decimals: a curve holding 0.118 SOL is not "0 SOL".
  const amt = (v: number) => (v === 0 ? "0" : v < 1 ? v.toFixed(2) : v < 10 ? v.toFixed(1) : String(Math.round(v)));
  const reserve = f?.graduated ? (f.poolSol != null ? `${amt(f.poolSol)} ${unitOf(r.mint)}` : null) : f?.curveSol != null ? `${amt(f.curveSol)} ${unitOf(r.mint)}` : null;
  const strip = (
    <header className="x-th">
      <div className="x-tid">
        <TokenPic src={pic} symbol={symbol} mint={r.mint} />
        <div className="x-tnm">
          <div className="x-tl1">
            <h1>{symbol}</h1>
            <span className="x-tname">{r.name || symbol}</span>
          </div>
          <div className="x-tl2">
            <Ca mint={r.mint} />
            <span className="x-tdot" />
            <span>{venue}</span>
            <span className="x-tdot" />
            <span>{ageOf(r)}</span>
            {(r.eyes ?? 0) >= 2 && (
              <>
                <span className="x-tdot" />
                <span title={t("People who opened this x-ray in the last hour: site, extension and bot, one count per person, scripts left out.")}>{t("{n} looked this hour", { n: r.eyes! })}</span>
              </>
            )}
            {f?.graduated && (
              <>
                <span className="x-tdot" />
                <span>{t("graduated")}</span>
              </>
            )}
          </div>
        </div>
      </div>
      <dl className="x-tst">
        <div className="x-tcap">
          <dt>{t("Market cap")}</dt>
          <dd>{cap != null ? usd(cap) : "-"}</dd>
        </div>
        {moves.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd className={v == null ? "" : v >= 0 ? "x-up" : "x-d"}>{v == null ? "-" : pctMove(v)}</dd>
          </div>
        ))}
        <div>
          <dt>{f?.graduated ? t("Pool") : t("Curve")}</dt>
          <dd>{reserve ?? "-"}</dd>
        </div>
        <div>
          <dt>{t("Vol 24h")}</dt>
          <dd>{market?.volH24 != null ? usd(market.volH24) : "-"}</dd>
        </div>
        {f && (
          <div>
            <dt>{t("Buys / sells")}</dt>
            <dd>
              <span className="x-up">{f.buys.toLocaleString("en-US")}</span>
              <span className="x-tsl"> / </span>
              <span className="x-d">{f.sells.toLocaleString("en-US")}</span>
            </dd>
          </div>
        )}
      </dl>
    </header>
  );
  return (
    <>
    {head && createPortal(<section className="x-pn x-thpn" aria-label={t("Coin")}>{strip}</section>, head)}
    <section className={`x-pn x-term ${span}`} aria-label={t("Chart")}>
      {!head && strip}
      <div className="x-tbar">
        <div className="x-tfs" role="tablist" aria-label={t("Interval")}>
          {(Object.keys(TF_SEC) as Tf[]).map((k) => (
            <button key={k} type="button" role="tab" aria-selected={shownTf === k} className={shownTf === k ? "on" : ""} onClick={() => setTf(k)}>
              {k}
            </button>
          ))}
        </div>
        {data && (
          <span className={`x-tlive ${isLive ? "on" : ""}`} title={isLive ? t("every trade from our own chain stream, about a second behind the chain") : t("candles from GeckoTerminal, refreshed every minute")}>
            <i />
            {isLive ? t("live") : t("1 min delay")}
          </span>
        )}
        <span className="x-tsince">
          {sinceLaunch !== null && (
            <>
              {t("since launch")} <span className={sinceLaunch >= 0 ? "x-up" : "x-d"}>{sinceLaunch >= 0 ? "+" : ""}{Math.round(sinceLaunch * 100)}%</span>
            </>
          )}
        </span>
        {evs.length > 0 && (
          <div className="x-chart-key">
            {([...new Set(evs.map((e) => e.kind))] as Kind[]).map((k) => (
              <span key={k}>
                <Glyph kind={k} />
                {t(KEY[k])}
              </span>
            ))}
          </div>
        )}
      </div>
      <div className="x-chart-box">
        {data === null ? (
          <div className="x-chart-empty">
            {t("No candles right now: the chart service has not listed this pool, or did not answer.")}{" "}
            <a className="x-link" href={`https://dexscreener.com/${chainOf(r.mint) === "solana" ? "solana" : chainOf(r.mint)}/${r.mint}`} target="_blank" rel="noreferrer">
              {t("Chart on DexScreener")}
            </a>
          </div>
        ) : (
          <>
            <div ref={box} className="x-chart-c" />
            <div ref={tip} className="x-chart-tip" />
            {data === undefined && <div className="x-chart-empty">{t("Reading the pool…")}</div>}
          </>
        )}
      </div>
    </section>
    </>
  );
}

type Tf = "1m" | "5m" | "15m" | "1h";
const TF_SEC: Record<Tf, number> = { "1m": 60, "5m": 300, "15m": 900, "1h": 3600 };

/** Minute candles rolled up into the interval shown. */
function bucket(cs: Candle[], sec: number): Candle[] {
  if (sec <= 60) return cs;
  const out = new Map<number, Candle>();
  for (const c of cs) {
    const k = Math.floor(c.time / sec) * sec;
    const b = out.get(k);
    if (!b) out.set(k, { ...c, time: k as UTCTimestamp });
    else (b.high = Math.max(b.high, c.high)), (b.low = Math.min(b.low, c.low)), (b.close = c.close);
  }
  return [...out.values()];
}

/** The coin's picture, or its first letter on a tinted disc when there is none or it fails. */
function TokenPic({ src, symbol, mint }: { src?: string; symbol: string; mint: string }) {
  const [bad, setBad] = useState(false);
  let h = 0;
  for (const ch of mint) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return src && !bad ? (
    <img className="x-tpic" src={src} alt="" width={44} height={44} onError={() => setBad(true)} />
  ) : (
    <span className="x-tpic x-tpic-l" style={{ background: `hsl(${h} 18% 14%)` }} aria-hidden="true">
      {symbol.slice(0, 1).toUpperCase()}
    </span>
  );
}

/** The contract address, shortened, copied on click. */
function Ca({ mint }: { mint: string }) {
  const [done, setDone] = useState(false);
  const copy = () => {
    void navigator.clipboard?.writeText(mint).then(() => {
      setDone(true);
      setTimeout(() => setDone(false), 1400);
    });
  };
  return (
    <button type="button" className={`x-tca ${done ? "ok" : ""}`} onClick={copy} title={mint}>
      {mint.slice(0, 4)}…{mint.slice(-4)}
      <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round">
        {done ? <path d="M3.5 8.5L6.5 11.5L12.5 4.5" strokeLinecap="round" /> : <><rect x="5.5" y="5.5" width="8" height="8" rx="1.5" /><path d="M10.5 3.5V3A1.5 1.5 0 0 0 9 1.5H3A1.5 1.5 0 0 0 1.5 3V9A1.5 1.5 0 0 0 3 10.5H3.5" /></>}
      </svg>
    </button>
  );
}

const KEY: Record<Kind, string> = { launch: "launch", bundle: "bundle", snipers: "snipers out", dev: "dev sold", call: "caller posted", radar: "radar signal", farm: "funder farm" };

/** The same glyph in the legend, as SVG. */
function Glyph({ kind }: { kind: Kind }) {
  const g = GLYPH[kind];
  return (
    <svg width="16" height="16" viewBox="-2 -2 20 20" aria-hidden="true">
      <circle cx="8" cy="8" r="9" fill="none" stroke={TONE[kind]} strokeWidth="1.1" />
      <g transform="translate(1.6 1.6) scale(0.8)" fill="none" stroke={TONE[kind]} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
        {g.stroke.map((d) => (
          <path key={d} d={d} />
        ))}
        {(g.fill ?? []).map((d) => (
          <path key={d} d={d} fill={TONE[kind]} stroke="none" />
        ))}
      </g>
    </svg>
  );
}

export default Terminal;
