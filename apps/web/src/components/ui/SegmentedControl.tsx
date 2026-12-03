import { type KeyboardEvent, type ReactNode, useId, useRef } from "react";
import { LayoutGroup, motion, useReducedMotion } from "framer-motion";

/**
 * A row of mutually exclusive options with a gliding selection, after 21st.dev's Segmented Control (kuratlielia),
 * restyled in the site's night tokens. Arrow keys, Home and End move the selection; only the selected option is a tab stop.
 */
export interface Segment {
  value: string;
  label: ReactNode;
}

export default function SegmentedControl({ options, value, onChange, label, className = "" }: { options: Segment[]; value: string; onChange: (v: string) => void; label?: string; className?: string }) {
  const id = useId();
  const reduced = useReducedMotion();
  const track = useRef<HTMLDivElement>(null);
  const at = Math.max(0, options.findIndex((o) => o.value === value));
  const onKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    const last = options.length - 1;
    const k = e.key;
    const to = k === "ArrowRight" || k === "ArrowDown" ? (at === last ? 0 : at + 1) : k === "ArrowLeft" || k === "ArrowUp" ? (at === 0 ? last : at - 1) : k === "Home" ? 0 : k === "End" ? last : -1;
    if (to < 0 || !options[to]) return;
    e.preventDefault();
    onChange(options[to].value);
    track.current?.querySelector<HTMLElement>(`[data-value="${CSS.escape(options[to].value)}"]`)?.focus({ preventScroll: true });
  };
  return (
    <div role="radiogroup" aria-label={label} className={`max-w-full overflow-x-auto ${className}`}>
      <LayoutGroup id={id}>
        <div ref={track} className="inline-flex gap-0.5 rounded-[8px] border border-line bg-night p-0.5">
          {options.map((o, i) => {
            const on = o.value === value;
            return (
              <button
                key={o.value}
                type="button"
                data-value={o.value}
                role="radio"
                aria-checked={on}
                tabIndex={i === at ? 0 : -1}
                onClick={() => onChange(o.value)}
                onKeyDown={onKey}
                className={`relative h-9 whitespace-nowrap rounded-[6px] px-3 sm:h-7 text-[12.5px] font-medium tabular-nums outline-none transition-colors focus-visible:ring-1 focus-visible:ring-white ${on ? "text-lit-ink" : "text-dim hover:text-white"}`}
              >
                {on && <motion.span layoutId="seg" aria-hidden="true" className="absolute inset-0 rounded-[6px] bg-white" transition={reduced ? { duration: 0 } : { type: "spring", stiffness: 520, damping: 40, mass: 0.7 }} />}
                <span className="relative">{o.label}</span>
              </button>
            );
          })}
        </div>
      </LayoutGroup>
    </div>
  );
}
