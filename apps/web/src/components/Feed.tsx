import { AnimatePresence, motion } from "framer-motion";
import { useEffect, useState } from "react";
import { hue, initials, picOf } from "./home/live";
import { NODE_URLS } from "../sim/live";
import { t, tChain } from "../i18n";
import { FEE_BPS, landed, quote, SOL_MINT, swap, swapEnabled } from "../swap";
import { walletProvider } from "../zoo";
import { Page } from "./site/Panel";
import { oddsPct } from "./XRay/ui";
import NumberTicker from "./NumberTicker";

const NORTH = NODE_URLS.find((u) => u.includes("north")) ?? NODE_URLS[0] ?? "";
const EASE = [0.215, 0.61, 0.355, 1] as const;

interface Coin {
  mint: string;
  symbol: string;
  name: string;
  createdAt: number;
  image?: string;
  verdict: "pass" | "caution";
  /**
   * The odds model's read: `run`, as of minute five, the chance it passes 85 SOL; `next`, the first line above its cap
   * now with the freshest read there is (from the curve between minutes 10 and 30, else minute five's).
   */
  odds?: { run: number; next?: Line | null; lines?: Line[] } | null;
  /** Coinbase-style label from the check: the volume is wallets selling back what they bought, or bump bots. */
  artificialVolume?: { pct: number | null; bumps: number } | null;
  reason: string | null;
  /** Reasons worse than what most coins with buyers carry; absent from an older node. */
  flags?: number;
  /** Other launches by the same wallet folded into this row on this board. */
  more?: number;
  buyers: number;
  buys: number;
  sells: number;
  devSoldPct: number | null;
  curveSol: number | null;
  progress: number;
  capSol: number | null;
  /** The cap it had when the feed first showed it, and when. */
  shownCapSol?: number | null;
  shownAt?: number | null;
  poolSol: number | null;
  graduated: boolean;
}
/** One odds line: the chance to pass `capSol`, read from where the curve stands now, or at minute five. */
interface Line {
  capSol: number;
  capUsd: number | null;
  p: number;
  read: "now" | "5min" | "early";
}
interface FeedBody {
  stream: { live: boolean };
  solUsd: number | null;
  new: Coin[];
  soon: Coin[];
  migrated: Coin[];
}
type Board = "new" | "soon" | "migrated";

const BOARDS: Array<{ id: Board; title: string; note: string }> = [
  { id: "new", title: "New", note: "the last ten minutes" },
  { id: "soon", title: "Soon", note: "a third of the curve or more" },
  { id: "migrated", title: "Migrated", note: "20+ buyers on the curve, 20+ SOL in the pool" },
];

/** Minute five's odds are a forecast for the first hour; after it they are the record (odds.ts SETTLED_AFTER_MIN). */
const ODDS_KEPT_MS = 60 * 60_000;
/** The odds model's cap lines in SOL (odds.ts): the run line, then the ladder. The feed's filter picks one. */
const GOALS = [85, 300, 700, 1400];
const MINS = [0.05, 0.1, 0.25, 0.5];
/** A line's odds still say something: read from the curve now, or minute five's within the first hour. */
const fresh = (c: Coin, l: Line) => l.read === "now" || Date.now() - c.createdAt < ODDS_KEPT_MS;
/**
 * A coin against the filter's goal: "passed" when it is already over that cap, its odds when they are fresh, null when
 * there is no read to go on (an older node, a coin the odds model never read, or minute five's odds past the hour).
 */
function goalOf(c: Coin, goal: number): { passed: true } | { passed: false; line: Line } | null {
  if (c.capSol !== null && c.capSol >= goal) return { passed: true };
  const lines = c.odds?.lines;
  if (!lines) return null;
  const l = lines.find((x) => x.capSol === goal);
  // Left out of the lines with the cap still under it: the curve's own read says it passed (live-odds.ts oddsAbove).
  if (!l) return c.odds ? { passed: true } : null;
  return fresh(c, l) ? { passed: false, line: l } : null;
}
const usd = (n: number) => (n >= 1e6 ? `$${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `$${(n / 1e3).toFixed(1)}K` : `$${Math.round(n)}`);
const age = (ms: number) => {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.round(s / 60)}m` : `${Math.round(s / 3600)}h`;
};
const read = (k: string, d: string) => {
  try {
    return localStorage.getItem(k) ?? d;
  } catch {
    return d;
  }
};
const keep = (k: string, v: string) => {
  try {
    localStorage.setItem(k, v);
  } catch {
    /* private window: the choice lasts the visit */
  }
};

/**
 * The boards as this browser last saw them, up to ten minutes old: a second visit opens on coins, not on empty
 * boxes, and the live read replaces them within a few seconds. Ages are counted from now, so they stay true.
 */
const LAST_KEY = "zoo-feed-last";
const LAST_KEPT_MS = 10 * 60_000;
const lastSeen = (): FeedBody | null => {
  try {
    const kept = JSON.parse(localStorage.getItem(LAST_KEY) ?? "null") as { at: number; body: FeedBody } | null;
    return kept && Date.now() - kept.at < LAST_KEPT_MS ? kept.body : null;
  } catch {
    return null;
  }
};

/** The 1-click buy: a Jupiter route for the amount set above the boards, signed by the reader's wallet. */
/** A wallet step that never answers (a request left open in the wallet) ends here instead of hanging the button. */
const withTimeout = <T,>(p: Promise<T>, ms: number): Promise<T> => Promise.race([p, new Promise<T>((_, no) => setTimeout(() => no(new Error("wallet-timeout")), ms))]);

function Buy({ coin, amount, onState }: { coin: Coin; amount: string; onState: (m: string | null) => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const go = async (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const sol = Number(amount);
    if (!Number.isFinite(sol) || sol <= 0) return onState(t("Set an amount in SOL first."));
    const w = walletProvider();
    if (!w) return onState(t("Install a Solana wallet such as Phantom, Jupiter or Solflare, then try again."));
    // Not connected: the Buy click itself connects. The wallet asks the reader once, the buy goes on, and later buys
    // need no second approval. (There is no connect button in the top bar; it used to point there.)
    if (!w.publicKey) {
      setBusy(t("Connect in wallet"));
      onState(t("Approve the connection in your wallet."));
      try {
        await withTimeout((w.connect as () => Promise<unknown>)(), 60_000);
      } catch (error) {
        setBusy(null);
        const msg = (error as Error).message ?? "";
        return onState(msg === "wallet-timeout" ? t("No answer from the wallet. Open it: a request may be waiting there.") : t("The wallet did not connect, so nothing was bought."));
      }
      if (!w.publicKey) {
        setBusy(null);
        return onState(t("The wallet did not connect, so nothing was bought."));
      }
    }
    setBusy(t("Routing…"));
    try {
      const owner = w.publicKey!.toString();
      setBusy(t("Routing…"));
      onState(t("Routing {s} SOL into ${sym}…", { s: amount, sym: coin.symbol }));
      const q = await quote(SOL_MINT, coin.mint, BigInt(Math.round(sol * 1e9)), 1500);
      setBusy(t("Confirm in wallet"));
      onState(t("Confirm the buy in your wallet."));
      const r = await withTimeout(swap(q, owner), 90_000);
      setBusy(t("Sent…"));
      onState(t("Sent. Waiting for the chain…"));
      const state = await landed(r.signature);
      onState(state === "confirmed" ? t("Bought ${sym}.", { sym: coin.symbol }) : state === "failed" ? t("The swap failed on chain. Nothing was bought.") : t("Sent, not confirmed yet. Check your wallet."));
    } catch (error) {
      const msg = (error as Error).message ?? "";
      onState(
        msg === "wallet-timeout"
          ? t("No answer from the wallet. Open it: a request may be waiting there.")
          : /reject|denied|cancel/i.test(msg)
            ? t("Cancelled in the wallet.")
            : /route|COULD_NOT_FIND|no route/i.test(msg)
              ? t("Jupiter has no route for this coin yet. Try again in a minute.")
              : t("The buy did not go through: {m}", { m: msg.slice(0, 80) }),
      );
    } finally {
      setBusy(null);
    }
  };
  return (
    <button type="button" onClick={go} disabled={busy !== null} className={`h-8 shrink-0 rounded-[7px] px-3 text-[12.5px] font-medium disabled:opacity-50 ${coin.verdict === "pass" ? "btn-primary" : "border border-line-2 text-white transition hover:border-fg-2 hover:bg-night-raised"}`}
      title={coin.verdict === "pass" ? undefined : t("caution: read the reason below before you buy")}
    >
      {busy ?? t("Buy {s}", { s: amount })}
    </button>
  );
}

/** The coin's picture, a small pump.fun thumbnail where there is one, over its first letters so a missing picture is never a blank square. */
function Pic({ c }: { c: Coin }) {
  const [broken, setBroken] = useState(false);
  const src = picOf(c.mint, c.image ?? undefined);
  return (
    <span className="relative grid h-10 w-10 shrink-0 place-items-center rounded-lg text-[13px] font-semibold text-white" style={{ background: `hsl(${hue(c.mint)} 14% 15%)` }}>
      {initials(c.symbol, c.mint)}
      {src && !broken && <img src={src} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(true)} className="absolute inset-0 h-full w-full rounded-lg object-cover" />}
    </span>
  );
}

/**
 * The odds a trader on this board asks: the first line above its cap with the freshest read, else minute five's run
 * odds. They lead the row: caution is on almost every coin with buyers, the odds tell them apart.
 */
function oddsOf(c: Coin, goal: number | null): { text: string; title: string } | null {
  const g = goal !== null ? goalOf(c, goal) : null;
  const n = g && !g.passed ? g.line : c.odds?.next;
  if (n && fresh(c, n))
    return {
      text: t("{p}% to pass {c}", { p: oddsPct(n.p), c: n.capUsd !== null ? usd(n.capUsd) : `${n.capSol} SOL` }),
      title: n.read === "now" ? t("from where the curve stands now") : n.read === "early" ? t("an early read, before minute five") : t("as read at minute five"),
    };
  if (c.odds && Number.isFinite(c.odds.run) && c.odds.next === undefined) return { text: t("{p}% to pass 85 SOL", { p: oddsPct(c.odds.run) }), title: t("as read at minute five") };
  return null;
}

/** Beside the odds: what is worse than usual on this coin, as a count; the reason itself is under the row. */
function Flags({ c }: { c: Coin }) {
  if (c.verdict === "pass")
    return (
      <span className="inline-flex h-5 shrink-0 items-center gap-1.5 rounded-[4px] border border-lit-edge px-1.5 text-[11.5px] font-medium text-lit">
        <span className="h-1.5 w-1.5 rounded-full bg-lit" />
        {t("no red flags")}
      </span>
    );
  const n = c.flags;
  if (n === undefined)
    return (
      <span className="inline-flex h-5 shrink-0 items-center gap-1.5 rounded-[4px] border border-[#4a3a22] px-1.5 text-[11.5px] font-medium text-warn">
        <span className="h-1.5 w-1.5 rounded-full bg-warn" />
        {t("caution")}
      </span>
    );
  return n > 0 ? (
    <span className="inline-flex h-5 shrink-0 items-center gap-1.5 rounded-[4px] border border-[#4a3a22] px-1.5 text-[11.5px] font-medium text-warn" title={t("worse than what most coins with buyers carry")}>
      <span className="h-1.5 w-1.5 rounded-full bg-warn" />
      {n === 1 ? t("1 flag") : t("{n} flags", { n })}
    </span>
  ) : (
    <span className="inline-flex h-5 shrink-0 items-center gap-1.5 rounded-[4px] border border-line-2 px-1.5 text-[11.5px] text-fg-2" title={t("a dev who sold, a sniper ring or a sold launch bundle: what most coins with buyers carry")}>
      <span className="h-1.5 w-1.5 rounded-full bg-[#59605c]" />
      {t("usual flags")}
    </span>
  );
}

function Row({ c, solUsd, amount, goal, onState }: { c: Coin; solUsd: number | null; amount: string; goal: number | null; onState: (m: string | null) => void }) {
  const pass = c.verdict === "pass";
  const odds = oddsOf(c, goal);
  const capUsd = c.capSol !== null && solUsd ? c.capSol * solUsd : null;
  // The cap it first showed up at: the reference once it has moved. Left out while it still reads the same.
  const shownUsd = c.shownCapSol != null && solUsd ? c.shownCapSol * solUsd : null;
  const moved = shownUsd !== null && (capUsd === null || usd(shownUsd) !== usd(capUsd));
  return (
    <motion.a
      layout
      href={`/xray?mint=${c.mint}`}
      onClick={() => {
        try {
          sessionStorage.setItem("zoo-back", "/feed");
        } catch {
          /* no back link then */
        }
      }}
      initial={{ opacity: 0, y: -10, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ duration: 0.35, ease: EASE }}
      className="group block border-b border-line px-3.5 py-3 transition last:border-b-0 hover:bg-night-raised"
    >
      <div className="flex items-center gap-3">
        <Pic c={c} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13.5px] font-medium text-white">
            ${c.symbol.replace(/^\$/, "")} <span className="text-[12.5px] font-normal text-dim">{c.name}</span>
          </p>
          <p className="mt-0.5 truncate text-[12px] text-dim">
            {age(c.createdAt)} · {capUsd !== null && (
              <>
                <NumberTicker value={capUsd} format={usd} className="text-white" />
                {" · "}
              </>
            )}
            {c.graduated && c.poolSol !== null ? `${t("pool {s} SOL", { s: c.poolSol < 10 ? c.poolSol.toFixed(1) : Math.round(c.poolSol) })} · ` : ""}
            {c.buyers === 1 ? t("1 buyer") : t("{n} buyers", { n: c.buyers })}
            {c.devSoldPct !== null ? ` · ${t("dev sold {p}%", { p: c.devSoldPct })}` : ""}
          </p>
        </div>
        {swapEnabled() && <Buy coin={c} amount={amount} onState={onState} />}
      </div>
      <div className="mt-2.5 flex items-center gap-2.5">
        {odds ? (
          <>
            <span className="inline-flex h-5 shrink-0 items-center rounded-[4px] border border-line-2 px-1.5 text-[11.5px] font-medium text-white tabular-nums" title={odds.title}>
              {odds.text}
            </span>
            <Flags c={c} />
          </>
        ) : (
          <Flags c={c} />
        )}
        {c.more ? (
          <span className="inline-flex h-5 shrink-0 items-center rounded-[4px] border border-line-2 px-1.5 text-[11.5px] text-fg-2 tabular-nums" title={t("This wallet has {n} more launches on this board, folded into its newest", { n: c.more })}>
            {t("+{n} from this wallet", { n: c.more })}
          </span>
        ) : null}
        {c.artificialVolume && (
          <span
            className="inline-flex h-5 shrink-0 items-center rounded-[4px] border border-[#4a3a22] px-1.5 text-[11.5px] text-warn"
            title={c.artificialVolume.pct !== null ? t("at least {p}% of the trading is wallets selling back what they just bought: volume, not holders", { p: c.artificialVolume.pct }) : t("a bot bought and sold it in the same transaction {n} times to keep it on the front page", { n: c.artificialVolume.bumps })}
          >
            {t("Artificial volume")}
          </span>
        )}
        {!c.graduated && (
          <span className="h-[3px] min-w-6 flex-1 overflow-hidden rounded-sm bg-night-raised" title={t("bonding curve")}>
            <span className="block h-full bg-[#59605c]" style={{ width: `${Math.round(c.progress * 100)}%` }} />
          </span>
        )}
        {c.graduated && (
          <>
            <span className="shrink-0 text-[11.5px] text-dim">{t("graduated")}</span>
            <span className="flex-1" />
          </>
        )}
        {/* Short of room, the words give way and the number stays: never a cut "fi" or "$...". */}
        {moved && (
          <span className="flex min-w-0 items-baseline gap-1 text-[11.5px] text-faint" title={t("first seen at {c}", { c: usd(shownUsd!) })}>
            <span className="min-w-0 truncate">{t("first seen at")}</span>
            <span className="shrink-0 tabular-nums">{usd(shownUsd!)}</span>
          </span>
        )}
      </div>
      {!pass && c.reason && <p className="mt-2 line-clamp-2 text-[12px] leading-snug text-fg-2">{tChain(c.reason)}</p>}
    </motion.a>
  );
}

/**
 * pump.fun's three boards, new, soon and migrated, with every coin the check calls avoid taken out. Coins come and
 * go as the tape reads them; a tap opens the full x-ray, the button buys through Jupiter with the reader's wallet.
 */
export default function Feed() {
  const [data, setData] = useState<FeedBody | null>(lastSeen);
  // Until the first live answer, the boards are the kept copy: the live dot waits for the real read.
  const [fresh, setFresh] = useState(false);
  const [failed, setFailed] = useState(false);
  const [strict, setStrict] = useState(() => read("zoo-feed-strict", "0") === "1");
  const [amount, setAmount] = useState(() => read("zoo-feed-amount", "0.1"));
  const [tab, setTab] = useState<Board>("new");
  // The odds filter: one cap goal and the least chance to pass it; off by default.
  const [goal, setGoal] = useState<number | null>(() => {
    const v = Number(read("zoo-feed-goal", "0"));
    return GOALS.includes(v) ? v : null;
  });
  const [minOdds, setMinOdds] = useState(() => {
    const v = Number(read("zoo-feed-min", "0.1"));
    return MINS.includes(v) ? v : 0.1;
  });
  const [state, setState] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    const load = () =>
      fetch(`${NORTH}/v1/chain/feed`)
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
        .then((b: FeedBody) => {
          if (!live) return;
          setData(b);
          setFresh(true);
          setFailed(false);
          keep(LAST_KEY, JSON.stringify({ at: Date.now(), body: b }));
        })
        .catch(() => live && setFailed(true));
    void load();
    const timer = window.setInterval(() => document.visibilityState === "visible" && void load(), 4_000);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, []);
  useEffect(() => {
    if (!state) return;
    const h = window.setTimeout(() => setState(null), 6_000);
    return () => window.clearTimeout(h);
  }, [state]);

  const byOdds = (c: Coin) => {
    if (goal === null) return true;
    const g = goalOf(c, goal);
    return g !== null && (g.passed || g.line.p >= minOdds);
  };
  const listOf = (b: Board) => (data?.[b] ?? []).filter((c) => (!strict || c.verdict === "pass") && byOdds(c));
  const capLabel = (sol: number) => (data?.solUsd ? usd(sol * data.solUsd) : `${sol} SOL`);

  const seg = (on: boolean) => `h-7 rounded-[5px] px-2.5 transition ${on ? "bg-night-raised text-white" : "text-dim hover:text-white"}`;
  return (
    <Page
      title={t("Every new coin. Minus the known scams.")}
      lead={t("New, soon and migrated coins, each checked as it trades.")}
      side={
        <>
          <span className="flex items-center gap-2 text-[12px] text-dim">
            <span className={`h-1.5 w-1.5 rounded-full ${fresh && data?.stream.live ? "animate-pulse bg-lit" : "bg-warn"}`} />
            {t("Live · avoid is never shown")}
          </span>
          <div className="flex rounded-[7px] border border-line p-0.5 text-[12px]">
            <button type="button" onClick={() => (setStrict(false), keep("zoo-feed-strict", "0"))} className={seg(!strict)}>
              {t("no red flags + caution")}
            </button>
            <button type="button" onClick={() => (setStrict(true), keep("zoo-feed-strict", "1"))} className={seg(strict)}>
              {t("no red flags only")}
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-[12px]">
            <span className="text-dim">{t("odds to pass")}</span>
            <div className="flex rounded-[7px] border border-line p-0.5" role="group" aria-label={t("odds to pass")}>
              <button type="button" onClick={() => (setGoal(null), keep("zoo-feed-goal", "0"))} className={seg(goal === null)} aria-pressed={goal === null}>
                {t("any")}
              </button>
              {GOALS.map((g) => (
                <button key={g} type="button" onClick={() => (setGoal(g), keep("zoo-feed-goal", String(g)))} className={`${seg(goal === g)} tabular-nums`} aria-pressed={goal === g}>
                  {capLabel(g)}
                </button>
              ))}
            </div>
            {goal !== null && (
              <>
                <span className="text-dim">{t("at least")}</span>
                <div className="flex rounded-[7px] border border-line p-0.5" role="group" aria-label={t("at least")}>
                  {MINS.map((m) => (
                    <button key={m} type="button" onClick={() => (setMinOdds(m), keep("zoo-feed-min", String(m)))} className={`${seg(minOdds === m)} tabular-nums`} aria-pressed={minOdds === m}>
                      {Math.round(m * 100)}%
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
          {swapEnabled() && (
            <label className="flex h-8 items-center gap-2 rounded-[7px] border border-line px-2.5 text-[12px] text-dim focus-within:border-lit-edge">
              {t("quick buy")}
              <input
                value={amount}
                onChange={(e) => {
                  const v = e.target.value.replace(/[^0-9.]/g, "").slice(0, 6);
                  setAmount(v);
                  keep("zoo-feed-amount", v);
                }}
                inputMode="decimal"
                aria-label={t("quick buy")}
                className="w-12 bg-transparent text-right text-white outline-none"
              />
              SOL
            </label>
          )}
        </>
      }
    >
      <div className="mb-3 flex gap-1 xl:hidden">
        {BOARDS.map((b) => (
          <button key={b.id} type="button" onClick={() => setTab(b.id)} className={`flex h-8 items-center gap-1.5 rounded-[7px] border px-3 text-[12.5px] transition ${tab === b.id ? "border-line-2 bg-night-raised text-white" : "border-line text-dim"}`}>
            {t(b.title)} <span className="text-faint">{data ? listOf(b.id).length : ""}</span>
          </button>
        ))}
      </div>

      {failed && !fresh && <p className="mb-3 text-[12.5px] text-warn">{t("The chain reader did not answer. Try again in a minute.")}</p>}

      <div className="grid gap-3 xl:grid-cols-3">
        {BOARDS.map((b) => {
          const list = listOf(b.id);
          return (
            <section key={b.id} className={`${tab === b.id ? "flex" : "hidden"} min-w-0 flex-col rounded-[12px] border border-line bg-night-surface xl:flex`}>
              <div className="flex h-10 shrink-0 items-center gap-2.5 border-b border-line px-3.5">
                <h2 className="text-[13px] font-medium text-white">{t(b.title)}</h2>
                <span className="text-[11.5px] text-faint">{data ? list.length : ""}</span>
                <span className="ml-auto min-w-0 truncate text-[11.5px] text-faint">{t(b.note)}</span>
              </div>
              <div className="flex max-h-[76vh] min-h-[200px] flex-col overflow-y-auto">
                <AnimatePresence initial={false}>
                  {list.map((c) => (
                    <Row key={c.mint} c={c} solUsd={data?.solUsd ?? null} amount={amount} goal={goal} onState={setState} />
                  ))}
                </AnimatePresence>
                {data && !list.length && <p className="px-3.5 py-8 text-center text-[12.5px] text-faint">{goal !== null ? t("Nothing here right now with those odds. Lower the odds or pick a nearer cap.") : t("Nothing here right now that the check lets through.")}</p>}
                {!data && !failed && Array.from({ length: 5 }, (_, i) => <div key={i} className="h-[78px] animate-pulse border-b border-line bg-night-raised/40" />)}
              </div>
            </section>
          );
        })}
      </div>

      <p className="mt-3 max-w-[90ch] text-[12px] leading-[1.6] text-dim">{t("No red flags means the known rug signs are not there, not that the coin goes up. Most fresh coins die either way. The quick buy routes through Jupiter with your own wallet; a {p}% fee goes to the zoo. Not financial advice.", { p: (FEE_BPS / 100).toString() })}</p>

      <AnimatePresence>
        {state && (
          <motion.p initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className="fixed bottom-5 left-1/2 z-50 max-w-[calc(100vw-32px)] -translate-x-1/2 rounded-[9px] border border-line-2 bg-night-raised px-4 py-2.5 text-[12.5px] text-white shadow-lg">
            {state}
          </motion.p>
        )}
      </AnimatePresence>
    </Page>
  );
}
