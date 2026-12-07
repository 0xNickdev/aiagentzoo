import type { ReactNode } from "react";
import { t } from "../../i18n";
import type { Market } from "./Market";
import type { Calls } from "./Calls";
import type { AccessState } from "./access";
import type { XRayReport } from "./types";

/** The sections of a report: the tabs under the chart, the last three the Pro deep check. */
export type Sec = "overview" | "trades" | "dev" | "first" | "setup" | "bundles" | "holders" | "calls" | "trace" | "sol" | "wallets";
export const SECS: Sec[] = ["overview", "trades", "dev", "first", "setup", "bundles", "holders", "calls", "trace", "sol", "wallets"];
/** The old tab names still open the right section, so links shared before keep working. */
export const OLD_TABS: Record<string, Sec> = { five: "first", network: "trace", map: "sol" };
export const secOf = (q: string | null): Sec => (q ? (OLD_TABS[q] ?? (SECS.includes(q as Sec) ? (q as Sec) : "overview")) : "overview");
export const SEC_NAME: Record<Sec, string> = {
  overview: "Overview",
  trades: "Trades",
  dev: "The dev",
  first: "First seconds",
  setup: "Launch setup",
  bundles: "Bundles",
  holders: "Holders",
  calls: "Who's calling it",
  trace: "Funding trace",
  sol: "Where SOL went",
  wallets: "All wallets",
};
export const DEEP_SECS: Sec[] = ["trace", "sol", "wallets"];

/** What every panel of a report reads from. */
export interface Ctx {
  r: XRayReport;
  access: AccessState;
  market: Market | null;
  calls: Calls | null;
  go: (s: Sec, anchor?: string) => void;
  onPick: (mint: string) => void;
  /** Spend the weekly free deep check on this mint, or show the Pro panel when it is spent. */
  unlock: () => void;
}

/** One panel: a hairline box with a 40px head, a title, an optional tag and a quiet meta line. */
export function Pn({ id, span, title, meta, tag, more, children, body = true, className = "" }: { id?: string; span: string; title: string; meta?: ReactNode; tag?: string; more?: { label: string; on: () => void }; children: ReactNode; body?: boolean; className?: string }) {
  return (
    <section className={`x-pn ${span} ${className}`} id={id} aria-label={title}>
      <div className="x-ph">
        <h2>{title}</h2>
        {tag && <span className="x-tag">{tag}</span>}
        {meta !== undefined && <span className="x-m">{meta}</span>}
        {more && (
          <button type="button" className="x-more" style={meta === undefined ? { marginLeft: "auto" } : undefined} onClick={more.on}>
            {more.label} →
          </button>
        )}
      </div>
      {body ? <div className="x-pb">{children}</div> : children}
    </section>
  );
}

/** Key-value rows on hairlines. */
export function Kv({ rows, flush }: { rows: Array<[string, ReactNode, ("d" | "up" | "w" | "")?] | null | false | undefined>; flush?: boolean }) {
  const list = rows.filter(Boolean) as Array<[string, ReactNode, string?]>;
  if (!list.length) return null;
  return (
    <div className={`x-kv ${flush ? "x-flush" : ""}`}>
      {list.map(([k, v, tone]) => (
        <div key={k}>
          <span>{k}</span>
          <b className={tone ? `x-${tone}` : ""}>{v}</b>
        </div>
      ))}
    </div>
  );
}

/** A locked deep-check part: says what is behind it, never shows made-up numbers. */
export function LockRow({ text, onUnlock, label }: { text: string; onUnlock: () => void; label?: string }) {
  return (
    <div className="x-lockrow">
      <p>
        <b>{t("Deep check")}</b> · {text}
      </p>
      <button type="button" className="x-mbtn" onClick={onUnlock}>
        {label ?? t("Unlock")}
      </button>
    </div>
  );
}

/** Odds as people read them: 0.01%, 0.1%, 2.7%, 11%. */
export const oddsPct = (p: number) => {
  const v = p * 100;
  return v >= 10 ? String(Math.round(v)) : v >= 0.1 ? v.toFixed(1) : v > 0 ? v.toFixed(2) : "0";
};
