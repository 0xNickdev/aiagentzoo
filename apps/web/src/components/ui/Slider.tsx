import { type KeyboardEvent, type PointerEvent, useRef, useState } from "react";
import { motion, useReducedMotion } from "framer-motion";

/**
 * A slider after 21st.dev's Minimal Slider (ai2) and micka_design's step slider, in the site's tokens: a 2px track with
 * a white fill, tick marks at the values that matter, a thumb with a large touch area, and the value riding above the
 * thumb while it moves. Drag, click the track, or use the arrows (Shift for ten steps), Home and End. `format` is what
 * a screen reader hears and what the bubble shows ("-40%", not "0.4").
 */
export default function Slider({ value, onChange, min, max, step, label, className = "", format, marks = [] }: { value: number; onChange: (v: number) => void; min: number; max: number; step: number; label: string; className?: string; format?: (v: number) => string; marks?: number[] }) {
  const reduced = useReducedMotion();
  const track = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState(false);
  const [focus, setFocus] = useState(false);
  const text = format ? format(value) : String(value);
  const clamp = (v: number) => Math.min(max, Math.max(min, Math.round(v / step) * step));
  const commit = (v: number) => {
    const c = Number(clamp(v).toFixed(6));
    if (c !== value) onChange(c);
  };
  const fromX = (x: number) => {
    const r = track.current?.getBoundingClientRect();
    if (!r || !r.width) return value;
    return min + Math.min(1, Math.max(0, (x - r.left) / r.width)) * (max - min);
  };
  const down = (e: PointerEvent) => {
    e.preventDefault();
    track.current?.setPointerCapture?.(e.pointerId);
    setDrag(true);
    commit(fromX(e.clientX));
  };
  const key = (e: KeyboardEvent) => {
    const d = e.shiftKey ? step * 10 : step;
    const k = e.key;
    const to = k === "ArrowLeft" || k === "ArrowDown" ? value - d : k === "ArrowRight" || k === "ArrowUp" ? value + d : k === "Home" ? min : k === "End" ? max : null;
    if (to === null) return;
    e.preventDefault();
    commit(to);
  };
  const pct = max > min ? ((value - min) / (max - min)) * 100 : 0;
  return (
    <div className={`relative flex min-h-8 touch-none select-none items-center ${className}`}>
      <div
        ref={track}
        onPointerDown={down}
        onPointerMove={(e) => drag && commit(fromX(e.clientX))}
        onPointerUp={(e) => {
          track.current?.releasePointerCapture?.(e.pointerId);
          setDrag(false);
        }}
        className="relative h-[2px] w-full cursor-pointer rounded-full bg-line-2 before:absolute before:-inset-y-3 before:inset-x-0 before:content-['']"
      >
        <div className="absolute inset-y-0 left-0 rounded-full bg-white" style={{ width: `${pct}%` }} />
        {marks.map((m) => {
          const at = max > min ? ((m - min) / (max - min)) * 100 : 0;
          return <span key={m} aria-hidden="true" className={`absolute top-1/2 h-2 w-px -translate-y-1/2 ${m <= value ? "bg-night" : "bg-line-2"}`} style={{ left: `${at}%` }} />;
        })}
        <motion.button
          type="button"
          role="slider"
          aria-label={label}
          aria-valuenow={value}
          aria-valuemin={min}
          aria-valuemax={max}
          aria-valuetext={text}
          onKeyDown={key}
          onFocus={() => setFocus(true)}
          onBlur={() => setFocus(false)}
          onPointerDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
            track.current?.setPointerCapture?.(e.pointerId);
            setDrag(true);
          }}
          className="absolute top-1/2 size-4 cursor-grab rounded-full border-2 border-night bg-white shadow-[0_1px_6px_rgba(0,0,0,0.5)] outline-none after:absolute after:-inset-3 after:content-[''] focus-visible:ring-2 focus-visible:ring-white/50 active:cursor-grabbing"
          // framer-motion owns the transform (it animates scale), so the centring goes through it too, not a CSS class.
          style={{ left: `${pct}%`, x: "-50%", y: "-50%" }}
          animate={{ scale: !reduced && drag ? 1.25 : 1 }}
          transition={reduced ? { duration: 0 } : { type: "spring", stiffness: 500, damping: 30, mass: 0.6 }}
        />
        {(drag || focus) && (
          <span aria-hidden="true" className="pointer-events-none absolute -top-8 -translate-x-1/2 rounded-[6px] bg-white px-1.5 py-0.5 text-[11.5px] font-medium tabular-nums text-lit-ink" style={{ left: `${pct}%` }}>
            {text}
          </span>
        )}
      </div>
    </div>
  );
}
