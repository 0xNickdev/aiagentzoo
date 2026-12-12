import { useReducedMotion } from "framer-motion";
import { WalletChip } from "./WalletChip";
import { useEffect, useRef, useState } from "react";
import { NODE_URLS } from "../sim/live";
import { t, tChain } from "../i18n";
import { BOT_URL } from "../links";
import { nodeOf, shortAddress, useGuardian } from "../zoo";
import RadarDisc from "./RadarDisc";
import RadarSoon from "./RadarSoon";
import RadarWebhooks from "./RadarWebhooks";
import CrowdSignals from "./CrowdSignals";
import { ConfirmedRecord, TrackRecord, useRadarRecord } from "./TrackRecord";
import { Performers } from "./Performers";
import { radarOpen } from "../radarRelease";
import { Btn, Page, Panel } from "./site/Panel";

const NORTH = NODE_URLS.find((u) => u.includes("north")) ?? NODE_URLS[0] ?? "";
/** Signals younger than this sit in the live list; older ones move to the history with what came of them. */
const LIVE_MS = 2 * 3_600_000;

interface Signal {
  mint: string;
  symbol: string;
  at: number;
  createdAt: number;
  capAtSignal: number;
  tier: "strong" | "watch" | "rule";
  models: Array<"RB" | "G">;
  reasons: string[];
  capNow: number | null;
  xNow: number | null;
  /** The graduated coin's pool was emptied: the low cap now is the liquidity left. */
  drained?: boolean;
  /** Confirmed at minute twenty (capAtSignal is then the minute-20 cap), or a minute-five candidate. */
  stage?: "candidate" | "confirmed" | "rejected";
  confirmedAt?: number;
  capAt5?: number;
  upX?: number;
  outcome?: { peakCap: number; peakX: number; graduated: boolean; peakAfterEntry?: number };
  /** The real entry 30 s after the confirmation: the cap then, and the average cap a 0.5 and a 2 SOL buy paid. */
  entry?: { at: number; cap: number | null; capPaid: { "0.5": number | null; "2": number | null } };
  /** The organic label from the minute-20 reading: a label only, nothing is hidden by it. */
  organic?: { tag: "organic" | "mixed" | "pumped" | "botted"; lines: string[] };
  /** The hard stops that rejected it at minute 20. */
  stops?: Array<{ key: string; line: string }>;
  /** Exit size at the confirmation: sellable under 5% price impact. */
  exit?: { sol: number; usd: number | null };
}

/** Exit guidance from the record (median peak 1.6x, most fall after): guidance, not advice. */
const EXIT_GUIDE = "take part at 2x from confirmation, the rest within 60 minutes or at a 50% drawdown from the peak";
/** The stops that rejected a coin, or the exit guidance on a confirmed one. */
const StopsExit = ({ s }: { s: Signal }) =>
  s.stops?.length ? (
    <div className="mt-1.5 text-[12px]">
      <span className="text-faint">{t("Rejected")}: </span>
      <span className="text-dim">{s.stops.map((x) => tChain(x.line)).join(" · ")}</span>
    </div>
  ) : s.stage === "confirmed" ? (
    <div className="mt-1.5 text-[12px] text-dim">
      <span className="text-faint">{t("Exit guide")}: </span>
      {t(EXIT_GUIDE)}
      {s.exit ? <span>. {s.exit.usd != null ? t("You could sell about {sol} SOL (${usd}) with under 5% price impact at confirmation", { sol: s.exit.sol, usd: s.exit.usd.toLocaleString("en-US") }) : t("You could sell about {sol} SOL with under 5% price impact at confirmation", { sol: s.exit.sol })}</span> : null}
    </div>
  ) : null;
/** When a signal counts as fired: its confirmation, or minute five for a candidate. */
const when = (s: Signal) => s.confirmedAt ?? s.at;
/** The cap a 0.5 SOL buy paid 30 s after the confirmation, and its best multiple after; null before the entry was read. */
const paid = (s: Signal) => s.entry?.capPaid["0.5"] ?? null;
const fromEntry = (s: Signal) => {
  const p = paid(s);
  return p && s.outcome?.peakAfterEntry != null ? s.outcome.peakAfterEntry / p : null;
};
interface Tally {
  n: number;
  x2: number;
  x5: number;
  graduated: number;
  medianPeakX: number | null;
}
interface RadarBody {
  access: "live" | "delayed";
  delayMin: number;
  state?: "sign-in" | "holders";
  model: { frozenAt: number };
  stats: {
    settledAfterHours: number;
    days: number;
    all: Tally;
    entry?: { delaySec: number; buy05: { n: number; x2: number; x5: number; medianPeakX: number | null }; buy2: { n: number; x2: number; medianPeakX: number | null }; medianEntryOverSignal: number | null };
  };
  today?: { scored: number; signals: number; lastSignalAt?: number | null };
  signals: Signal[];
  /** The minute-five candidates, for holders who ask with ?stage=early. */
  candidates?: Signal[];
}

const ago = (ms: number) => {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.round(s / 60)}m` : s < 86_400 ? `${Math.round(s / 3600)}h` : `${Math.round(s / 86_400)}d`;
};
/** "12 min ago" style for the counter: words, not a bare letter. */
const agoLong = (ms: number) => {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  return s < 60 ? t("{n} s", { n: s }) : s < 3600 ? t("{n} min", { n: Math.round(s / 60) }) : s < 86_400 ? t("{n} h", { n: Math.round(s / 3600) }) : t("{n} d", { n: Math.round(s / 86_400) });
};
/** The SOL price north sent with the signals; caps read in dollars once it is known. */
let radarSolUsd: number | null = null;
const usdShort = (v: number) => (v >= 1e6 ? `$${(v / 1e6).toFixed(1)}M` : `$${(v / 1e3).toFixed(v >= 1e5 ? 0 : 1)}k`);
const sol = (v: number | null | undefined) => (v == null ? "-" : radarSolUsd ? usdShort(v * radarSolUsd) : `${v >= 100 ? Math.round(v) : v.toFixed(1)} SOL`);
/** "237 SOL cap at 5 minutes" in dollars when the price is known. */
const dollarReason = (r: string) => {
  if (!radarSolUsd) return r;
  const m = /^([\d.]+) SOL cap at 5 minutes$/.exec(r);
  if (m) return `${usdShort(Number(m[1]) * radarSolUsd)} cap at 5 minutes`;
  const n = /^([\d.]+) SOL in$/.exec(r);
  if (n) return `${usdShort(Number(n[1]) * radarSolUsd)} in`;
  return r;
};
const times = (v: number | null | undefined) => (v == null ? "-" : `${v >= 10 ? Math.round(v) : v.toFixed(1)}x`);

/** A number that eases to its new value instead of jumping; instant when the reader asks for less motion. */
function Morph({ value, format }: { value: number | null; format: (v: number | null) => string }) {
  const still = useReducedMotion();
  const [shown, setShown] = useState(value);
  const from = useRef(value);
  useEffect(() => {
    if (still || value == null || from.current == null) {
      from.current = value;
      return void setShown(value);
    }
    const a = from.current, b = value, t0 = performance.now();
    let raf = 0;
    const step = (now: number) => {
      const k = Math.min(1, (now - t0) / 500);
      const v = a + (b - a) * (1 - (1 - k) ** 3);
      setShown(v);
      if (k < 1) raf = requestAnimationFrame(step);
      else from.current = b;
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value, still]);
  return <span className="tabular-nums">{format(shown)}</span>;
}

/** A cell that washes grey for a moment when its value changes, with an up or down glyph (never colour alone). */
function Wash({ value, children }: { value: number | null; children: React.ReactNode }) {
  const prev = useRef(value);
  const [dir, setDir] = useState<0 | 1 | -1>(0);
  useEffect(() => {
    if (prev.current != null && value != null && value !== prev.current) {
      setDir(value > prev.current ? 1 : -1);
      const h = window.setTimeout(() => setDir(0), 1_400);
      prev.current = value;
      return () => window.clearTimeout(h);
    }
    prev.current = value;
  }, [value]);
  return (
    <span className={`rounded-[4px] px-1 ${dir ? "bg-white/15" : "bg-transparent"}`} style={{ transition: dir ? "none" : "background-color 1.4s" }}>
      {children}
      <span aria-hidden className="ml-0.5 inline-block w-2 text-dim">{dir === 1 ? "↑" : dir === -1 ? "↓" : ""}</span>
    </span>
  );
}

/** Its own width, so the table turns into cards in a narrow column, not only on a narrow screen. */
function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [w, setW] = useState(1000);
  useEffect(() => {
    if (!ref.current) return;
    const o = new ResizeObserver(([e]) => e && setW(e.contentRect.width));
    o.observe(ref.current);
    return () => o.disconnect();
  }, []);
  return [ref, w] as const;
}

/** The runner radar: coins the frozen models see real demand on at minute five; live for holders, an hour late for everyone else. */
export function RadarLive() {
  const { session, signIn, busy, error: signError } = useGuardian();
  const [data, setData] = useState<RadarBody | null>(null);
  const [failed, setFailed] = useState(false);
  const [tick, setTick] = useState(0);
  const [tg, setTg] = useState<{ code: string } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const [pastShown, setPastShown] = useState(30);
  const [said, setSaid] = useState("");
  /** Holders can look at the minute-five candidates, before the minute-20 confirmation. */
  const [early, setEarly] = useState(false);
  const [boxRef, width] = useWidth<HTMLDivElement>();
  const seen = useRef<Set<string> | null>(null);
  const record = useRadarRecord();

  useEffect(() => {
    let live = true;
    const guardian = session ? { publicKey: session.publicKey, message: session.message, signature: session.signature } : null;
    const load = () =>
      fetch(`${NORTH}/v1/radar${early ? "?stage=early" : ""}`, guardian ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ guardian }) } : undefined)
        .then(async (r) => {
          // A 403 still carries the hour-late list: the page shows that, with the reason live is locked.
          if (!r.ok && r.status !== 403) throw new Error(String(r.status));
          return (await r.json()) as RadarBody;
        })
        .then((b) => {
          if (!live) return;
          radarSolUsd = (b as { solUsd?: number | null }).solUsd ?? radarSolUsd;
          setData(b);
          setFailed(false);
          // Screen readers hear new signals, at most once per poll.
          const fresh = b.signals.filter((s) => seen.current && !seen.current.has(s.mint));
          seen.current = new Set(b.signals.map((s) => s.mint));
          if (fresh.length) setSaid(t("{n} new signal: {s}", { n: fresh.length, s: fresh.map((s) => `$${s.symbol}`).join(", ") }));
        })
        .catch(() => live && setFailed(true));
    void load();
    const timer = window.setInterval(() => document.visibilityState === "visible" && void load(), 5_000);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [session, tick, early]);
  // Ages tick every second between polls.
  const [, setNow] = useState(0);
  useEffect(() => {
    const h = window.setInterval(() => setNow((n) => n + 1), 1_000);
    return () => window.clearInterval(h);
  }, []);

  const linkTelegram = async () => {
    if (!session) return void signIn();
    const n = await nodeOf("beaver");
    const r = n
      ? await fetch(`${n.url}/v1/tg/link`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ guardian: { publicKey: session.publicKey, message: session.message, signature: session.signature } }) }).catch(() => null)
      : null;
    if (r?.ok) setTg((await r.json()) as { code: string });
    else setNote(t("Could not make a code. Try again in a minute."));
  };

  const now = Date.now();
  const holder = data?.access === "live";
  const showEarly = holder && early && Array.isArray(data?.candidates);
  const list = showEarly ? data!.candidates! : (data?.signals ?? []);
  const recent = list.filter((s) => now - when(s) < LIVE_MS);
  // Each row's price since a little before its signal, from the node's own candles, every 15 s.
  const sparkKey = recent.map((s) => s.mint).join(",");
  const [sparks, setSparks] = useState<Record<string, Array<[number, number]>>>({});
  useEffect(() => {
    if (!NORTH || !sparkKey) return;
    let live = true;
    const read = () => {
      if (document.visibilityState !== "visible") return;
      fetch(`${NORTH}/v1/chain/sparks?mints=${sparkKey}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((j: { sparks?: Record<string, Array<[number, number]>> } | null) => live && j?.sparks && setSparks(j.sparks))
        .catch(() => {});
    };
    read();
    const iv = setInterval(read, 15_000);
    return () => {
      live = false;
      clearInterval(iv);
    };
  }, [sparkKey]);
  const past = list.filter((s) => now - when(s) >= LIVE_MS);
  // The real-entry columns appear once a signal in the history has one (recorded from 12 Dec 2026).
  const withEntry = past.some((s) => paid(s) != null);
  const best = (data?.signals ?? [])
    .filter((s) => s.outcome && now - when(s) < 24 * 3_600_000)
    .sort((a, b) => (b.outcome?.peakX ?? 0) - (a.outcome?.peakX ?? 0))[0];
  // The node says when the newest signal fired to everyone (time only), so the hour-late page is not stuck on "-".
  const lastAt = data?.today?.lastSignalAt ?? (data?.signals[0] ? when(data.signals[0]) : null);
  const frozen = data ? new Date(data.model.frozenAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }) : "21 Nov";
  const cards = width < 640;

  return (
    <Page
      title={t("Runner radar")}
      lead={t("Real demand at minute five, confirmed at minute twenty. A watchlist, not a call to buy.")}
      side={
        <span className="flex items-center gap-2 text-[12px] text-dim">
          <span className={`h-1.5 w-1.5 rounded-full ${holder ? "animate-pulse bg-white" : "bg-dim"}`} />
          {holder ? t("Live · holders") : t("An hour late · live for holders of 500,000 $ZOOAGENCY")}
        </span>
      }
    >
      <p className="sr-only" aria-live="polite">{said}</p>

      <section className="mb-3 grid items-center gap-5 rounded-[12px] border border-line bg-night-surface p-3.5 sm:grid-cols-[minmax(0,150px)_1fr]">
        <div className="mx-auto w-full max-w-[150px]">
          <RadarDisc blips={recent.map((s) => ({ ...s, at: when(s) }))} active={active} onActive={setActive} />
        </div>
        <div className="grid min-w-0 grid-cols-3 gap-3">
          <Counter k={t("confirmed today")} v={data?.today?.signals ?? null} />
          <Counter k={t("coins scored today")} v={data?.today?.scored ?? null} />
          <div className="flex min-w-0 flex-col gap-2">
            <span className="text-[12px] text-dim">{t("last confirmed")}</span>
            <span className="text-[22px] font-medium leading-none tracking-[-0.035em] text-white sm:text-[28px] tabular-nums">{lastAt ? t("{a} ago", { a: agoLong(lastAt) }) : "-"}</span>
          </div>
          <p className="col-span-3 text-[12.5px] leading-[1.55] text-dim">{t("Confirmed at minute 20: up 20% since minute five, dev kept half.")} {t("Rule only: the minute-five model passed it over, the minute-20 rule and the hard stops alone let it through.")}</p>
        </div>
      </section>

      {best && best.outcome && best.outcome.peakX >= 2 ? (
        <a
          href={`/xray?mint=${best.mint}`}
          className="mb-3 flex flex-wrap items-baseline gap-x-2 gap-y-1 rounded-[10px] border border-line bg-panel px-4 py-3 text-[14px] text-fg-2 hover:border-line-2"
        >
          <span className="text-faint">{t("best signal of the last 24 hours")}:</span>
          <span className="font-medium text-white">${best.symbol}</span>
          <span className="font-medium text-white tabular-nums">{times(best.outcome.peakX)}</span>
          <span className="tabular-nums">
            {sol(best.capAtSignal)} → {sol(best.outcome.peakCap)} {t("from confirmation to peak")}
            {best.outcome.graduated ? `, ${t("graduated")}` : ""}
          </span>
          <span className="ml-auto text-faint">{t("{a} ago", { a: ago(when(best)) })} · X-Ray ↗</span>
        </a>
      ) : null}
      {!holder && (
        <div className="mb-3 flex flex-col gap-3 rounded-[12px] border border-line bg-night-surface p-3.5 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-[13px] leading-[1.55] text-fg-2">
            {data?.state === "holders"
              ? t("This wallet holds less than 500,000 $ZOOAGENCY, so you see signals an hour after they fire. Top up and the page goes live, no need to sign in again.")
              : t("Signals fire live for holders of 500,000 $ZOOAGENCY. Everyone else sees them an hour later, with what happened since.")}
          </p>
          {!session ? (
            <Btn primary onClick={() => void signIn()}>
              {busy ? t("Signing…") : t("Sign in with your wallet")}
            </Btn>
          ) : (
            <Btn href="/token">{t("Get $ZOOAGENCY")}</Btn>
          )}
        </div>
      )}
      {signError && <p className="mb-3 text-[12.5px] text-danger">{signError}</p>}

      <div className="grid gap-3 lg:grid-cols-12">
        <Panel title={t("Live signals")} meta={showEarly ? t("the minute-five candidates, before confirmation") : holder ? t("the last 2 hours · refreshes every 5 seconds") : t("the last 2 hours, an hour late")} className="lg:col-span-12" bodyClass="p-0">
          <div ref={boxRef}>
            {holder && (
              <div className="flex items-center justify-end border-b border-line px-3.5 py-2">
                <button
                  type="button"
                  aria-pressed={early}
                  onClick={() => setEarly((v) => !v)}
                  className={`rounded-[6px] border px-2 py-0.5 text-[12px] ${early ? "border-white text-white" : "border-line-2 text-dim hover:text-white"}`}
                >
                  {t("Early (minute 5)")}
                </button>
              </div>
            )}
            {failed && !data && (
              <div className="flex items-center justify-between gap-3 px-3.5 py-6 text-[12.5px] text-dim">
                {t("The chain reader did not answer.")}
                <Btn onClick={() => setTick((n) => n + 1)}>{t("Retry")}</Btn>
              </div>
            )}
            {!data && !failed && Array.from({ length: 4 }, (_, i) => <div key={i} className="h-[86px] animate-pulse border-b border-line bg-night-raised/40" />)}
            {data && !recent.length && <p className="px-3.5 py-8 text-center text-[12.5px] text-faint">{t("Waiting for the next signal. Most hours have a few; some have none.")}</p>}
            {!cards && recent.length > 0 && (
              <div className="grid grid-cols-[minmax(0,1.4fr)_64px_90px_112px_110px_64px_56px] gap-x-3 border-b border-line px-3.5 py-2 text-[11.5px] text-faint">
                <span>{t("Coin and why")}</span>
                <span>{t("Age")}</span>
                <span className="text-right">{t(showEarly ? "Cap at signal" : "Cap at confirmation")}</span>
                <span>{t("Since the signal")}</span>
                <span className="text-right">{t("Cap now, move")}</span>
                <span>{t("Tier")}</span>
                <span />
              </div>
            )}
            {recent.map((s) => (
              <div
                key={s.mint}
                onPointerEnter={() => setActive(s.mint)}
                onPointerLeave={() => setActive(null)}
                className={`radar-row border-b border-line last:border-0 ${active === s.mint ? "bg-night-raised" : ""}`}
              >
                {cards ? <Card s={s} spark={sparks[s.mint]} /> : <Line s={s} spark={sparks[s.mint]} />}
              </div>
            ))}
          </div>
        </Panel>


        <Panel title={t("Results of confirmed signals")} meta={t(showEarly ? "how each coin moved after its signal" : "how each coin moved after confirmation")} action={<a href="/radar/record" className="text-fg-2 hover:text-white">{t("Every signal since 27 Nov")} →</a>} className="lg:col-span-12" bodyClass="p-0">
          {!showEarly && <ConfirmedRecord rec={record} />}
          {!showEarly && data?.stats.entry && data.stats.entry.buy05.n > 0 ? <EntryRecord e={data.stats.entry} /> : null}
          {data && !past.length ? (
            <p className="px-3.5 py-8 text-center text-[12.5px] leading-[1.55] text-faint">{t("Nothing older than two hours yet.")}</p>
          ) : cards ? (
            <div>
              {past.slice(0, pastShown).map((s) => (
                <PastCard key={s.mint} s={s} />
              ))}
              {past.length > pastShown && pastShown < 150 && (
                <button type="button" onClick={() => setPastShown((n) => n + 30)} className="w-full border-t border-line px-3.5 py-3 text-center text-[12.5px] text-fg-2 hover:text-white">
                  {t("Show {n} more", { n: Math.min(30, Math.min(past.length, 150) - pastShown) })}
                </button>
              )}
            </div>
          ) : (
          <div className="overflow-x-auto">
            <table className={`w-full ${withEntry ? "min-w-[880px]" : "min-w-[720px]"} text-left text-[12.5px]`}>
              <thead className="text-[11.5px] text-faint">
                <tr className="border-b border-line">
                  <th className="px-3.5 py-2 font-normal">{t("Coin")}</th>
                  <th className="px-3.5 py-2 font-normal">{t("Signal")}</th>
                  <th className="px-3.5 py-2 font-normal">{t("Tier")}</th>
                  <th className="px-3.5 py-2 text-right font-normal">{t(showEarly ? "Cap at signal" : "Cap at confirmation")}</th>
                  <th className="px-3.5 py-2 text-right font-normal">{t("Highest after")}</th>
                  {withEntry && <th className="px-3.5 py-2 text-right font-normal" title={t("A 0.5 SOL buy 30 s after the confirmation, with its price impact")}>{t("Real entry")}</th>}
                  {withEntry && <th className="px-3.5 py-2 text-right font-normal">{t("Best from entry")}</th>}
                  <th className="px-3.5 py-2 text-right font-normal">{t("Now")}</th>
                  <th className="px-3.5 py-2 text-right font-normal">{t("Graduated")}</th>
                  <th className="px-3.5 py-2 font-normal">{t("Buying")}</th>
                </tr>
              </thead>
              <tbody className="tabular-nums">
                {past.slice(0, 150).map((s) => (
                  <tr key={s.mint} className="border-b border-line last:border-0">
                    <td className="px-3.5 py-2">
                      <a href={`/xray?mint=${s.mint}`} className="font-medium text-white hover:underline">
                        ${s.symbol}
                      </a>
                    </td>
                    <td className="px-3.5 py-2 text-dim">{t("{a} ago", { a: ago(when(s)) })}</td>
                    <td className="px-3.5 py-2 text-dim">{stageNote(s) ?? t(tierWord(s.tier))}</td>
                    <td className="px-3.5 py-2 text-right text-fg-2">{sol(s.capAtSignal)}</td>
                    <td className="px-3.5 py-2 text-right text-fg-2">{s.outcome ? `${sol(s.outcome.peakCap)} · ${times(s.outcome.peakX)}` : "-"}</td>
                    {withEntry && <td className="px-3.5 py-2 text-right text-fg-2">{sol(paid(s))}</td>}
                    {withEntry && <td className="px-3.5 py-2 text-right text-fg-2">{times(fromEntry(s))}</td>}
                    <td className="px-3.5 py-2 text-right text-fg-2">{s.capNow == null ? "-" : `${sol(s.capNow)} · ${times(s.xNow)}${s.drained ? ` · ${t("pool drained")}` : ""}`}</td>
                    <td className="px-3.5 py-2 text-right text-fg-2">{s.outcome ? t(s.outcome.graduated ? "yes" : "no") : "-"}</td>
                    <td className="px-3.5 py-2" title={s.organic?.lines.map((r) => tChain(r)).join(" · ")}>{s.organic ? <OrganicTag s={s} /> : <span className="text-faint">-</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          )}
        </Panel>

        <Performers />
        <CrowdSignals north={NORTH} guardian={session ? { publicKey: session.publicKey, message: session.message, signature: session.signature } : null} />
        <TrackRecord rec={record} />
        {holder && session && <RadarWebhooks north={NORTH} guardian={{ publicKey: session.publicKey, message: session.message, signature: session.signature }} />}
        {/* The bot, at the foot: one line, for holders who want the signals in Telegram. */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-[12px] border border-line bg-night-surface px-3.5 py-2.5 lg:col-span-12">
          <p className="min-w-0 flex-1 text-[12.5px] leading-[1.5] text-fg-2">
            <span className="text-white">{t("In Telegram")}</span>
            <span className="text-faint"> · {t("holders")} · </span>
            {t("Link your wallet to the bot, then send /radar on for confirmed signals, or /radar all for the minute-five candidates too.")}
            {tg && (
              <span className="text-dim">
                {" "}
                {t("Or send")} <span className="font-mono text-fg-2">/link {tg.code}</span> {t("to the bot. The code lasts 15 minutes.")}
              </span>
            )}
            {note && <span className="text-danger"> {note}</span>}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {!session ? (
              <Btn onClick={() => void signIn()}>{t("Sign in with your wallet")}</Btn>
            ) : tg ? (
              <Btn href={`${BOT_URL}?start=link-${tg.code}`}>{t("Open the bot to link ↗")}</Btn>
            ) : (
              <Btn onClick={() => void linkTelegram()}>{t("Link Telegram")}</Btn>
            )}
            <WalletChip />
          </div>
        </div>
      </div>

    </Page>
  );
}

function Counter({ k, v }: { k: string; v: number | null }) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <span className="text-[12px] text-dim">{k}</span>
      <span className="text-[22px] font-medium leading-none tracking-[-0.035em] text-white sm:text-[28px]">
        <Morph value={v} format={(x) => (x == null ? "-" : Math.round(x).toLocaleString("en-US"))} />
      </span>
    </div>
  );
}

/** A candidate says it is early or failed the minute-20 check; a confirmed signal shows only its tier. */
const stageNote = (s: Signal) => (s.stage === "rejected" ? t("rejected at minute 20") : s.stage === "candidate" ? t("early, not confirmed") : null);
/** "rule only": the model did not pick it at minute five, the minute-20 rule and the hard stops did. */
const tierWord = (tier: Signal["tier"]) => (tier === "rule" ? "rule only" : tier);
const Tier = ({ s }: { s: Signal }) => (
  <span className={`inline-block rounded-[4px] border px-[5px] text-[10.5px] leading-4 ${s.tier === "strong" ? "border-white text-white" : "border-line-2 text-dim"}`}>{t(tierWord(s.tier))}</span>
);
/** "up 1.6x since minute 5" under a confirmed signal's cap, or why a candidate is not confirmed. */
const Since = ({ s }: { s: Signal }) => {
  const note = stageNote(s);
  if (note) return <span className="block text-[11.5px] text-faint">{note}</span>;
  return s.upX != null ? <span className="block text-[11.5px] text-faint">{t("up {x}x since minute 5", { x: s.upX.toFixed(1) })}</span> : null;
};
const Now = ({ s }: { s: Signal }) => (
  <Wash value={s.capNow}>
    <span className="text-white">
      <Morph value={s.capNow} format={sol} />
    </span>{" "}
    <span className="text-dim">
      <Morph value={s.xNow} format={times} />
    </span>
    {s.drained ? <span className="block text-[11.5px] text-dim">{t("pool drained")}</span> : null}
    {s.outcome && s.outcome.peakX > (s.xNow ?? 0) ? (
      <span className="block text-[11.5px] text-faint">
        {t("peak")} <span className="text-fg-2">{sol(s.outcome.peakCap)}</span> {times(s.outcome.peakX)}
        {s.outcome.graduated ? ` · ${t("graduated")}` : ""}
      </span>
    ) : null}
  </Wash>
);

const TAG = { organic: "organic", mixed: "mixed", pumped: "looks pumped", botted: "looks botted" } as const;
/** The organic tag in words, solid text: white for organic, dim for mixed, faint for looks pumped. */
const OrganicTag = ({ s }: { s: Signal }) =>
  s.organic ? <span className={s.organic.tag === "organic" ? "text-white" : s.organic.tag === "pumped" || s.organic.tag === "botted" ? "text-faint" : "text-dim"}>{t(TAG[s.organic.tag])}</span> : null;
/** The tag and its two or three lines, under the model's reasons. */
const OrganicLines = ({ s }: { s: Signal }) =>
  s.organic ? (
    <div className="mt-1.5 text-[12px]">
      <span className="text-faint">{t("Buying")}: </span>
      <OrganicTag s={s} />
      <ul className="mt-0.5 flex flex-col gap-0.5 text-dim">
        {s.organic.lines.map((r) => (
          <li key={r}>{tChain(r)}</li>
        ))}
      </ul>
    </div>
  ) : null;
/** The organic lines, then the stops or the exit guidance. */
const SignalNotes = ({ s }: { s: Signal }) => (
  <>
    <OrganicLines s={s} />
    <StopsExit s={s} />
  </>
);

/**
 * The price since the signal, drawn small: from ten minutes before it to now, a tick where it fired and a dashed line
 * at the entry. White while above the entry, red below it. Nothing drawn until the node has candles for the coin.
 */
function Spark({ s, pts, w = 110, h = 30 }: { s: Signal; pts?: Array<[number, number]>; w?: number | "100%"; h?: number }) {
  const at = Math.floor(when(s) / 1000);
  const p = (pts ?? []).filter(([x]) => x >= at - 600);
  if (p.length < 2) return <span className="block text-[11.5px] text-faint">{pts ? "-" : ""}</span>;
  const W = 200;
  const xs = p.map(([x]) => x);
  const x0 = Math.min(...xs, at);
  const x1 = Math.max(...xs);
  const entry = s.capAtSignal;
  const ys = [...p.map(([, y]) => y), entry];
  const lo = Math.min(...ys);
  const hi = Math.max(...ys);
  const X = (x: number) => ((x - x0) / Math.max(1, x1 - x0)) * W;
  const Y = (y: number) => h - 3 - ((y - lo) / Math.max(1e-9, hi - lo)) * (h - 6);
  const up = p[p.length - 1]![1] >= entry;
  const color = up ? "var(--color-fg-2, #e6e9e7)" : "#ff5a4f";
  return (
    <svg viewBox={`0 0 ${W} ${h}`} width={w} height={h} preserveAspectRatio="none" aria-label={t("price since the signal")} className="block overflow-visible">
      <line x1={0} x2={W} y1={Y(entry)} y2={Y(entry)} stroke="#232c27" strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />
      <line x1={X(at)} x2={X(at)} y1={2} y2={h - 2} stroke="#7d8681" vectorEffect="non-scaling-stroke" />
      <polyline points={p.map(([x, y]) => `${X(x).toFixed(1)},${Y(y).toFixed(1)}`).join(" ")} fill="none" stroke={color} strokeWidth={1.25} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
      <circle cx={X(p[p.length - 1]![0])} cy={Y(p[p.length - 1]![1])} r={2} fill={color} />
    </svg>
  );
}

function Line({ s, spark }: { s: Signal; spark?: Array<[number, number]> }) {
  return (
    <div className="grid grid-cols-[minmax(0,1.4fr)_64px_90px_112px_110px_64px_56px] items-start gap-x-3 px-3.5 py-3 text-[12.5px]">
      <div className="min-w-0">
        <a href={`/xray?mint=${s.mint}`} className="truncate text-[15px] font-medium tracking-[-0.02em] text-white hover:underline">
          ${s.symbol}
        </a>
        <ul className="mt-1 flex flex-col gap-0.5 text-fg-2">
          {s.reasons.map((r) => (
            <li key={r}>{tChain(dollarReason(r))}</li>
          ))}
        </ul>
        <SignalNotes s={s} />
      </div>
      <span className="pt-0.5 text-dim tabular-nums">{ago(when(s))}</span>
      <span className="pt-0.5 text-right text-fg-2 tabular-nums">
        {sol(s.capAtSignal)}
        <Since s={s} />
      </span>
      <a href={`/xray?mint=${s.mint}`} className="pt-1" aria-label={t("Open the chart")}>
        <Spark s={s} pts={spark} />
      </a>
      <span className="pt-0.5 text-right">
        <Now s={s} />
      </span>
      <span className="pt-0.5">
        <Tier s={s} />
      </span>
      <a href={`/xray?mint=${s.mint}`} className="pt-0.5 text-right text-dim hover:text-white">
        {t("X-Ray ↗")}
      </a>
    </div>
  );
}

function Card({ s, spark }: { s: Signal; spark?: Array<[number, number]> }) {
  return (
    <div className="flex flex-col gap-2 px-3.5 py-3 text-[12.5px]">
      <div className="flex items-baseline gap-2">
        <a href={`/xray?mint=${s.mint}`} className="truncate text-[16px] font-medium tracking-[-0.02em] text-white hover:underline">
          ${s.symbol}
        </a>
        <Tier s={s} />
        <span className="ml-auto text-faint tabular-nums">{t("{a} ago", { a: ago(when(s)) })}</span>
      </div>
      <ul className="flex flex-col gap-0.5 text-fg-2">
        {s.reasons.map((r) => (
          <li key={r}>{tChain(dollarReason(r))}</li>
        ))}
      </ul>
      <OrganicLines s={s} />
      <a href={`/xray?mint=${s.mint}`} aria-label={t("Open the chart")}>
        <Spark s={s} pts={spark} w="100%" h={40} />
      </a>
      <Since s={s} />
      <div className="flex items-center gap-4">
        <span>
          <span className="text-faint">{t("at signal")}</span> <span className="text-fg-2 tabular-nums">{sol(s.capAtSignal)}</span>
        </span>
        <span>
          <span className="text-faint">{t("now")}</span> <Now s={s} />
        </span>
        <a href={`/xray?mint=${s.mint}`} className="ml-auto text-dim hover:text-white">
          {t("X-Ray ↗")}
        </a>
      </div>
    </div>
  );
}

/** The settled record again from a real entry: what a buyer who read the confirmation and bought 30 s later got. */
function EntryRecord({ e }: { e: NonNullable<RadarBody["stats"]["entry"]> }) {
  const b = e.buy05;
  const pct = (k: number) => `${Math.round((k / Math.max(b.n, 1)) * 100)}%`;
  const moved = e.medianEntryOverSignal != null ? Math.round((e.medianEntryOverSignal - 1) * 1000) / 10 : null;
  return (
    <p className="max-w-[100ch] border-b border-line px-3.5 py-3 text-[13px] leading-[1.6] text-fg-2">
      {t("From a real entry, a 0.5 SOL buy {s} s after the confirmation with its price impact: {n} settled signals, {x2} reached 2x, {x5} reached 5x, median best {m}.", {
        s: e.delaySec,
        n: b.n.toLocaleString("en-US"),
        x2: pct(b.x2),
        x5: pct(b.x5),
        m: times(b.medianPeakX),
      })}{" "}
      {moved != null ? t("In those {s} s the cap moved {d}% (median).", { s: e.delaySec, d: moved > 0 ? `+${moved}` : `${moved}` }) : null}{" "}
      <span className="text-dim">{t("Fees are not counted. Recorded from 12 Dec 2026; older signals have no real entry.")}</span>
    </p>
  );
}

/** A history row as a card for a narrow column: the same six facts, two to a line. */
function PastCard({ s }: { s: Signal }) {
  // Three numbers in a row, the tags under them; the reasons and the exit guide fold away. A phone scrolled through
  // 150 of these fully open was 48,000 pixels of the same exit guide.
  const num = (k: string, v: string, x?: string) => (
    <span className="flex min-w-0 flex-col gap-0.5">
      <span className="truncate text-[11px] text-faint">{k}</span>
      <span className="truncate text-fg-2 tabular-nums">
        {v}
        {x ? <span className="text-faint"> · {x}</span> : null}
      </span>
    </span>
  );
  const why = s.organic?.lines.length || s.stops?.length || s.stage === "confirmed";
  return (
    <div className="flex flex-col gap-2 border-b border-line px-3.5 py-3 text-[12.5px] last:border-0">
      <div className="flex items-baseline gap-2">
        <a href={`/xray?mint=${s.mint}`} className="truncate text-[15px] font-medium tracking-[-0.02em] text-white hover:underline">
          ${s.symbol}
        </a>
        <Tier s={s} />
        <span className="ml-auto shrink-0 text-faint tabular-nums">{t("{a} ago", { a: ago(when(s)) })}</span>
      </div>
      <div className="grid grid-cols-3 gap-2">
        {num(t(s.stage === "confirmed" ? "At confirmation" : "At signal"), sol(s.capAtSignal))}
        {num(t("Highest after"), s.outcome ? sol(s.outcome.peakCap) : "-", s.outcome ? times(s.outcome.peakX) : undefined)}
        {num(t("Now"), s.capNow == null ? "-" : sol(s.capNow), s.capNow == null ? undefined : times(s.xNow))}
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-dim">
        {s.outcome ? <span>{t(s.outcome.graduated ? "graduated" : "not graduated")}</span> : null}
        {paid(s) ? (
          <span className="tabular-nums">
            <span className="text-faint">{t("Real entry")}: </span>
            {sol(paid(s))}
            {fromEntry(s) != null ? ` · ${t("best {x} from it", { x: times(fromEntry(s)) })}` : ""}
          </span>
        ) : null}
        {s.drained ? <span className="text-danger">{t("pool drained")}</span> : null}
        {s.organic ? (
          <span>
            <span className="text-faint">{t("Buying")}: </span>
            <OrganicTag s={s} />
          </span>
        ) : null}
      </div>
      {why ? (
        <details className="group text-[12px]">
          <summary className="cursor-pointer list-none text-faint hover:text-fg-2">
            <span className="group-open:hidden">{t("Details")} ▸</span>
            <span className="hidden group-open:inline">{t("Details")} ▾</span>
          </summary>
          {s.organic ? <p className="mt-1.5 text-dim">{s.organic.lines.map((r) => tChain(r)).join(" · ")}</p> : null}
          <StopsExit s={s} />
        </details>
      ) : null}
    </div>
  );
}

/** Until the release moment the page is a countdown; it opens by itself when the clock runs out. */
export default function Radar() {
  const [open, setOpen] = useState(radarOpen);
  return open ? <RadarLive /> : <RadarSoon onOpen={() => setOpen(true)} />;
}
