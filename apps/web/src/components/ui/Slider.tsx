import { type KeyboardEvent, type PointerEvent, useRef, useState } from "react";
import { motion, useReducedMotion } from "framer-motion";

/**
 * A hairline slider after 21st.dev's Minimal Slider (ai2), in the site's tokens: a thin track, a white fill and a small
 * thumb with a larger invisible touch area. Drag, click the track, or use the arrows (Shift for ten steps), Home and End.
 */
export default function Slider({ value, onChange, min, max, step, label, className = "" }: { value: number; onChange: (v: number) => void; min: number; max: number; step: number; label: string; className?: string }) {
  const reduced = useReducedMotion();
  const track = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState(false);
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
    <div className={`relative flex min-h-6 touch-none select-none items-center ${className}`}>
      <div
        ref={track}
        onPointerDown={down}
        onPointerMove={(e) => drag && commit(fromX(e.clientX))}
        onPointerUp={(e) => {
          track.current?.releasePointerCapture?.(e.pointerId);
          setDrag(false);
        }}
        className="relative h-px w-full cursor-pointer bg-line-2"
      >
        <div className="absolute inset-y-0 left-0 bg-white" style={{ width: `${pct}%` }} />
        <motion.button
          type="button"
          role="slider"
          aria-label={label}
          aria-valuenow={value}
          aria-valuemin={min}
          aria-valuemax={max}
          onKeyDown={key}
          onPointerDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
            track.current?.setPointerCapture?.(e.pointerId);
            setDrag(true);
          }}
          className="absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white outline-none after:absolute after:-inset-2 after:content-[''] focus-visible:ring-2 focus-visible:ring-white/40"
          style={{ left: `${pct}%` }}
          animate={{ scale: !reduced && drag ? 1.3 : 1 }}
          transition={reduced ? { duration: 0 } : { type: "spring", stiffness: 500, damping: 30, mass: 0.6 }}
        />
      </div>
    </div>
  );
}
