import { useEffect, useMemo, useRef, useState } from "react";
import { useReducedMotion } from "framer-motion";
import { t } from "../../i18n";

/**
 * Every graded launch as one square, ordered left to right by the odds we gave it at minute five, lit white when it
 * passed the chosen line on CoinGecko's candles. The light gathering at the right edge is the claim, drawn from the data.
 * Changing the line re-sorts the field: each launch travels to its new place.
 */
export type FieldCoin = [mint: string, symbol: string, p0: number, p1: number, p2: number, p3: number, peakSol: number, listed: 0 | 1, weight: number];

const LIT = "#ffffff";
const DIM = "#26302b";
const GONE = "#121815";

interface Layout {
  cols: number;
  rows: number;
  pitch: number;
  size: number;
  ox: number;
}

function layoutOf(n: number, w: number, h: number): Layout {
  // The pitch that fills the box with n squares, column by column.
  let pitch = Math.sqrt((w * h) / Math.max(n, 1));
  let rows = Math.max(1, Math.floor(h / pitch));
  let cols = Math.ceil(n / rows);
  while (cols * pitch > w && pitch > 1) {
    pitch -= 0.1;
    rows = Math.max(1, Math.floor(h / pitch));
    cols = Math.ceil(n / rows);
  }
  const size = Math.max(1, pitch * 0.7);
  return { cols, rows, pitch, size, ox: (w - cols * pitch) / 2 };
}

const pctOf = (p: number) => (p >= 0.1 ? `${Math.round(p * 100)}%` : p >= 0.01 ? `${(p * 100).toFixed(1)}%` : `${(p * 100).toFixed(2)}%`);
const usdOf = (v: number) => (v >= 1e6 ? `$${(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `$${(v / 1e3).toFixed(1)}K` : `$${Math.round(v)}`);

export default function LaunchField({ coins, rung, lineSol, solUsd, height = 280 }: { coins: FieldCoin[]; rung: number; lineSol: number; solUsd: number; height?: number }) {
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const reduced = useReducedMotion();
  const [w, setW] = useState(0);
  const [hover, setHover] = useState<{ i: number; x: number; y: number } | null>(null);
  // Order by this line's odds. Equal odds are many; they are ordered by a hash of the mint, never by outcome, so the
  // field cannot draw a pattern the odds did not make.
  const hash = useMemo(() => coins.map((c) => {
    let h = 2166136261;
    for (let i = 0; i < c[0].length; i++) h = Math.imul(h ^ c[0].charCodeAt(i), 16777619);
    return h >>> 0;
  }), [coins]);
  const order = useMemo(() => coins.map((_, i) => i).sort((a, b) => (coins[a]![2 + rung] as number) - (coins[b]![2 + rung] as number) || hash[a]! - hash[b]!), [coins, rung, hash]);
  const rankOf = useMemo(() => {
    const r = new Int32Array(coins.length);
    order.forEach((ci, k) => (r[ci] = k));
    return r;
  }, [order, coins.length]);
  const lay = useMemo(() => layoutOf(coins.length, w, height), [coins.length, w, height]);
  const pos = useRef<Float32Array | null>(null);
  const shown = useRef(0);
  const seen = useRef(false);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.floor(e!.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const cv = canvas.current;
    if (!cv || !w || !coins.length) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    cv.width = Math.round(w * dpr);
    cv.height = Math.round(height * dpr);
    const ctx = cv.getContext("2d")!;
    const n = coins.length;
    const target = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) {
      const k = rankOf[i]!;
      const col = Math.floor(k / lay.rows);
      // Bottom up inside a column, so higher odds sit to the right and the column fills like a level.
      const row = lay.rows - 1 - (k % lay.rows);
      target[i * 2] = lay.ox + col * lay.pitch;
      target[i * 2 + 1] = row * lay.pitch;
    }
    const from = pos.current && pos.current.length === target.length ? pos.current.slice() : target.slice();
    const lit = new Uint8Array(n);
    for (let i = 0; i < n; i++) lit[i] = coins[i]![6] >= lineSol ? 1 : coins[i]![7] ? 0 : 2;
    const first = !seen.current;
    const start = performance.now();
    const MOVE = reduced ? 0 : 700;
    const SWEEP = reduced ? 0 : 1400;
    let raf = 0;
    const ease = (x: number) => (x >= 1 ? 1 : 1 - Math.pow(2, -10 * x));
    const draw = (now: number) => {
      const el = now - start;
      const m = MOVE ? ease(el / MOVE) : 1;
      // The first time: the field sweeps in from the left; the lit squares come up after their column.
      const sweep = first ? (SWEEP ? ease(el / SWEEP) : 1) : 1;
      const edge = lay.ox + sweep * (lay.cols * lay.pitch + 40);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, height);
      const cur = first ? target : new Float32Array(n * 2);
      if (!first) for (let j = 0; j < n * 2; j++) cur[j] = from[j]! + (target[j]! - from[j]!) * m;
      for (const pass of [2, 0, 1]) {
        ctx.fillStyle = pass === 1 ? LIT : pass === 0 ? DIM : GONE;
        for (let i = 0; i < n; i++) {
          if (lit[i] !== pass) continue;
          const x = cur[i * 2]!;
          if (x > edge) continue;
          if (pass === 1 && first && x > edge - 40) {
            ctx.globalAlpha = Math.max(0, (edge - x) / 40);
            ctx.fillRect(x, cur[i * 2 + 1]!, lay.size, lay.size);
            ctx.globalAlpha = 1;
            continue;
          }
          ctx.fillRect(x, cur[i * 2 + 1]!, lay.size, lay.size);
        }
      }
      pos.current = cur;
      shown.current = el;
      if (el < Math.max(first ? SWEEP : MOVE, 1)) raf = requestAnimationFrame(draw);
      else pos.current = target;
    };
    const go = () => {
      raf = requestAnimationFrame(draw);
      seen.current = true;
    };
    // Wait until the field is on screen before the first sweep.
    if (first && !reduced && "IntersectionObserver" in window) {
      const io = new IntersectionObserver(
        (es) => {
          if (es.some((e) => e.isIntersecting)) {
            io.disconnect();
            go();
          }
        },
        { threshold: 0.35 },
      );
      io.observe(cv);
      return () => {
        io.disconnect();
        cancelAnimationFrame(raf);
      };
    }
    go();
    return () => cancelAnimationFrame(raf);
  }, [w, height, lay, rankOf, coins, lineSol, reduced]);

  const at = (e: React.PointerEvent) => {
    const r = canvas.current!.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    const col = Math.floor((x - lay.ox) / lay.pitch);
    const row = lay.rows - 1 - Math.floor(y / lay.pitch);
    if (col < 0 || col >= lay.cols || row < 0 || row >= lay.rows) return setHover(null);
    const k = col * lay.rows + row;
    if (k >= order.length) return setHover(null);
    setHover({ i: order[k]!, x, y });
  };

  // The odds where the field stands at a few ranks, for the ruler under it.
  const ticks = (w < 640 ? [0.5, 0.99] : [0.5, 0.9, 0.99]).map((q) => {
    const k = Math.min(order.length - 1, Math.floor(order.length * q));
    const col = Math.floor(k / lay.rows);
    return { q, x: lay.ox + col * lay.pitch, p: (coins[order[k]!]?.[2 + rung] as number | undefined) ?? 0 };
  });
  const h = hover ? coins[hover.i] : null;
  return (
    <div ref={wrap} className="relative select-none">
      <canvas
        ref={canvas}
        style={{ width: w || "100%", height }}
        className="block cursor-crosshair"
        onPointerMove={at}
        onPointerLeave={() => setHover(null)}
        onClick={() => h && (location.href = `/xray?mint=${h[0]}`)}
        role="img"
        aria-label={t("{n} launches ordered by our odds; the ones that passed {c} are lit", { n: coins.length.toLocaleString("en-US"), c: usdOf(lineSol * solUsd) })}
      />
      {h && hover && (
        <div
          className="pointer-events-none absolute z-10 min-w-[180px] rounded-[8px] border border-line-2 bg-night-raised px-3 py-2 text-[12px] leading-[1.55] text-fg-2 shadow-[0_8px_24px_rgba(0,0,0,0.5)]"
          style={{ left: Math.min(hover.x + 14, Math.max(0, w - 200)), top: Math.max(0, hover.y - 70) }}
        >
          <div className="font-medium text-white">${h[1].replace(/^\$+/, "") || h[0].slice(0, 6)}</div>
          <div className="tabular-nums">{t("odds {p}", { p: pctOf(h[2 + rung] as number) })}</div>
          <div className="tabular-nums">{!h[7] ? t("not on CoinGecko") : h[6] >= lineSol ? t("passed · peak {v}", { v: usdOf(h[6] * solUsd) }) : h[6] ? t("peak {v}", { v: usdOf(h[6] * solUsd) }) : t("no trades after min 5")}</div>
        </div>
      )}
      <div className="relative mt-3 h-12 text-[11.5px] text-faint tabular-nums">
        <div className="absolute inset-x-0 top-0 h-px bg-line-2" style={{ left: lay.ox, width: lay.cols * lay.pitch }} />
        {w >= 640 && (
          <span className="absolute left-0 top-2.5" style={{ left: lay.ox }}>
            {t("lowest odds")}
          </span>
        )}
        {ticks.map((k) => (
          <span key={k.q} className={`absolute top-0 whitespace-nowrap pt-2.5 ${k.x > w - 110 ? "-translate-x-full text-right" : "-translate-x-1/2 text-center"}`} style={{ left: k.x }}>
            <i className={`absolute top-0 w-px bg-dim ${k.q === 0.99 && w >= 640 ? "h-5" : "h-1.5"} ${k.x > w - 110 ? "right-0" : "left-1/2"}`} />
            <span className={k.q === 0.99 && w >= 640 ? "block pt-4" : ""}>{k.q === 0.5 ? t("median {p}", { p: pctOf(k.p) }) : t("top {q} from {p}", { q: `${Math.round((1 - k.q) * 100)}%`, p: pctOf(k.p) })}</span>
          </span>
        ))}
      </div>
    </div>
  );
}
