import { motion } from "framer-motion";
import { chainName, explorer, explorerName, rememberChains } from "../chain";
import { TagList, Tags, type WalletTag } from "./WalletTags";
import { type ReactNode, useEffect, useState } from "react";
import { NODE_URLS } from "../sim/live";
import { t } from "../i18n";
import { secs } from "./XRayRadar";
import { type LaunchOutcome, launchOutcome } from "../outcome";
import DevHabits, { type Habits } from "./DevHabits";
import { agoTight, short } from "../format";

const NORTH = NODE_URLS.find((u) => u.includes("north")) ?? NODE_URLS[0] ?? "";
const sym = (s: string) => s.replace(/^\$+/, "");
const VENUE: Record<string, string> = { "pump.fun": "pump.fun", launchlab: "LaunchLab", dbc: "Meteora", raydium: "Raydium", cpmm: "Raydium CPMM", damm: "Meteora DAMM v2", dlmm: "Meteora DLMM", stonk: "StonkFun" };

interface Profile {
  wallet: string;
  dev: ({
    launches24h: number;
    launches48h: number;
    dumped: number;
    medianDumpMin: number | null;
    graduated: number;
    builder: { launches: number; grew: number; graduated: number; aliveGraduated: number; dumped: number; isBuilder: boolean } | null;
    launches: Array<{ mint: string; symbol: string; createdAt: number; venue: string; buyers: number; early: number } & LaunchOutcome>;
    regulars: Array<{ wallet: string; launches: number; snipes48h: number }>;
  } & Habits) | null;
  funding: { funder: string | null; funderIsHot: boolean; siblings: Array<{ wallet: string; launches48h: number; dumped: number }>; siblingDumped48h: number } | null;
  funded: { hot: boolean; creators: Array<{ wallet: string; launches48h: number; dumped: number }> };
  sniper: { snipes48h: number; soldOut: number; medianExitSec: number | null; topCreators: Array<{ creator: string; launches: number }>; recent: Array<{ mint: string; symbol: string; createdAt: number }> } | null;
  /** The node's marks for this wallet: the same ones the x-ray shows next to the first-seconds wallets. */
  tags?: WalletTag[];
  cabal?: number | null;
  accounts: Array<{ social: { url: string; label: string; kind: string }; launches: number; fastDumps: number; creators: number }>;
}

/** A link to another wallet's page, and a small one out to Solscan. */
export function WalletLink({ a, onWallet, className = "" }: { a: string; onWallet: (w: string) => void; className?: string }) {
  return (
    <span className={`tabular-nums inline-flex items-baseline gap-1.5 ${className}`}>
      <button type="button" onClick={() => onWallet(a)} className="underline decoration-faint underline-offset-4 transition hover:text-white hover:decoration-dim">
        {short(a)}
      </button>
      <a href={explorer(a)} target="_blank" rel="noopener noreferrer" title={explorerName(a)} className="text-[11.5px] text-faint hover:text-white">
        ↗
      </a>
    </span>
  );
}

function Box({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section className="x-pn">
      <div className="x-ph">
        <h2>{t(title)}</h2>
        {note && <span className="x-m">{t(note)}</span>}
      </div>
      <div className="x-pb">{children}</div>
    </section>
  );
}

function Num({ k, v, bad }: { k: string; v: string; bad?: boolean }) {
  return (
    <div className="min-w-0 bg-night-surface px-3.5 py-3">
      <p className="flex items-center gap-1.5 truncate text-[12px] text-dim">
        {bad && <span className="h-1.5 w-1.5 rounded-full bg-danger" />}
        {t(k)}
      </p>
      <p className="tabular-nums mt-1.5 text-[22px] font-medium leading-none tracking-[-0.03em] text-white">{v}</p>
    </div>
  );
}

type Tone = "bad" | "good" | "plain";
/** The wallet in three parts: a small tag that carries the colour, a short white headline with the numbers, a quiet line under it. */
function lead(p: Profile): { tag: string; title: string; sub?: string; tone: Tone } {
  const d = p.dev;
  if (d && d.builder?.isBuilder)
    return { tag: t("Track record"), title: t("{g} of {n} launches grew.", { g: d.builder.grew, n: d.builder.launches }), sub: t("They still hold liquidity, and this dev has not dumped them."), tone: "good" };
  // Launch spam: dozens of coins nobody buys. "0 dumped" there means nobody to dump on, not an honest dev.
  // A coin that graduated in its first second has its buyers in the pool, not on the curve: it is not empty.
  const empty = d ? d.launches.filter((x) => x.buyers <= 1 && !x.graduated).length : 0;
  if (d && d.launches48h >= 10 && d.launches.length && empty / d.launches.length >= 0.6)
    return {
      tag: t("Launch spam"),
      title: t("{n} coins in two days. {z} of the last {k} never got a buyer.", { n: d.launches48h, z: empty, k: d.launches.length }),
      sub: t("Nothing to dump when nobody buys, so 0 dumped says nothing here. Buy one and you may be its only buyer."),
      tone: "bad",
    };
  if (d && d.launches48h >= 3 && d.dumped >= Math.ceil(d.launches48h * 0.6))
    return {
      tag: t("Serial dumper"),
      title: t("{n} launches in two days. {d} dumped.", { n: d.launches48h, d: d.dumped }),
      sub: (d.medianDumpMin ?? 0) === 0 ? t("Usually in the same minute it launched.") : t("Usually {m} min after launch.", { m: d.medianDumpMin ?? 0 }),
      tone: "bad",
    };
  if (p.funded.creators.length >= 2 && !p.funded.hot) {
    const dumps = p.funded.creators.reduce((n, c) => n + c.dumped, 0);
    return { tag: t("Pays for other devs"), title: t("Funded {n} launch wallets.", { n: p.funded.creators.length }), sub: t("{d} dumps between them in two days.", { d: dumps }), tone: dumps >= 3 ? "bad" : "plain" };
  }
  if (p.sniper && p.sniper.snipes48h >= 10)
    return { tag: t("Sniper"), title: t("{n} launches sniped in two days.", { n: p.sniper.snipes48h }), sub: t("Sold out of {o}, usually {x} after buying.", { o: p.sniper.soldOut, x: secs(p.sniper.medianExitSec) }), tone: "bad" };
  if (d && d.graduated >= 1 && d.dumped === 0) return { tag: t("Dev"), title: t("{g} launches graduated.", { g: d.graduated }), sub: t("No dump from this dev in two days."), tone: "plain" };
  if (d) return { tag: t("Dev"), title: t("{n} launches in two days. {d} dumped.", { n: d.launches48h, d: d.dumped }), tone: d.dumped >= 2 ? "bad" : "plain" };
  if (p.funded.hot && !p.sniper?.snipes48h) return { tag: t("Exchange or router"), title: t("Sends money to everyone."), sub: t("Being paid from here ties no one together."), tone: "plain" };
  return { tag: t("First-second buyer"), title: t("In the first seconds of {n} launches.", { n: p.sniper?.snipes48h ?? 0 }), sub: t("Over the last two days."), tone: "plain" };
}

/** A wallet's page: as a dev, as a first-second buyer and as the one who pays for devs. Every address leads on. */
export default function WalletProfile({ wallet, onToken, onWallet }: { wallet: string; onToken: (mint: string) => void; onWallet: (w: string) => void }) {
  const [p, setP] = useState<Profile | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  // Bumped by "Try again" to read the wallet once more after a dropped request.
  const [attempt, setAttempt] = useState(0);
  const [dropped, setDropped] = useState(false);
  useEffect(() => {
    setP(undefined);
    setError(null);
    setDropped(false);
    let live = true;
    fetch(`${NORTH}/v1/wallet/${wallet}`)
      .then(async (r) => {
        const b = (await r.json().catch(() => null)) as (Profile & { error?: string }) | null;
        if (!live) return;
        rememberChains(b);
        if (r.ok && !b?.funded) throw new Error("bad body");
        if (r.ok && b) setP(b);
        else {
          setP(null);
          setDropped(r.status === 429 || r.status >= 500);
          setError(r.status === 429 ? t("Too many lookups this minute. Try again in a minute.") : r.status >= 500 ? t("The chain reader did not answer. Try again in a minute.") : t("This wallet did not launch, snipe or fund a launch the stream saw in the last two days."));
        }
      })
      .catch(() => live && (setP(null), setDropped(true), setError(t("The chain reader did not answer. Try again in a minute."))));
    return () => {
      live = false;
    };
  }, [wallet, attempt]);

  if (p === undefined) return <div className="x-pn h-64 animate-pulse" />;
  if (!p)
    return (
      <div className="x-pn px-5 py-8 text-center sm:px-10">
        <p className="text-[11.5px] text-faint">{t("wallet")}</p>
        <p className="font-mono mt-2 break-all text-[12px] text-fg-2">{wallet}</p>
        <p className="mx-auto mt-5 max-w-xl text-[12px] text-danger">{error}</p>
        <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
          {dropped && (
            <button type="button" onClick={() => setAttempt((n) => n + 1)} className="x-btn">
              {t("Try again")}
            </button>
          )}
          <a href={explorer(wallet)} target="_blank" rel="noopener noreferrer" className="x-btn">
            {explorerName(wallet)} ↗
          </a>
        </div>
      </div>
    );

  const l = lead(p);
  const roles = [p.dev && t("dev"), p.sniper && t("first-second buyer"), p.funded.creators.length > 0 && !p.funded.hot && t("pays for devs"), p.funded.hot && t("exchange or router")].filter(Boolean) as string[];
  const d = p.dev;
  return (
    <motion.section initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} className="min-w-0">
      <div className="space-y-3">
        <div className="x-pn p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="tabular-nums flex min-w-0 flex-wrap items-center gap-2 text-[12px] text-dim">
              {t("wallet")} · {roles.join(" · ")}
              <Tags tags={p.tags} />
            </p>
            <span className="flex items-center gap-3 text-[12px]">
              <button type="button" onClick={() => void navigator.clipboard?.writeText(wallet)} className="tabular-nums text-dim hover:text-white">
                {t("copy")}
              </button>
              <a href={explorer(wallet)} target="_blank" rel="noopener noreferrer" className="tabular-nums text-dim underline decoration-faint underline-offset-4 hover:text-white">
                {explorerName(wallet)} ↗
              </a>
            </span>
          </div>
          <p className="font-mono mt-2 break-all text-[12px] text-fg-2">{wallet}</p>
          <div className="mt-5">
            <p className={`flex items-center gap-2 text-[12px] font-medium [&::first-letter]:uppercase ${l.tone === "bad" ? "text-danger" : l.tone === "good" ? "text-lit" : "text-dim"}`}>
              <span className="h-1.5 w-1.5 rounded-full bg-current" />
              {l.tag}
            </p>
            <h2 className="mt-2.5 max-w-4xl text-[24px] font-medium leading-[1.15] tracking-[-0.03em] text-white sm:text-[30px]">{l.title}</h2>
            {l.sub && <p className="mt-2 text-[13.5px] text-dim">{l.sub}</p>}
          <TagList tags={p.tags} />
          {p.cabal && (
            <a href={`/cabals?id=${p.cabal}`} className="mt-2 inline-block text-[12px] text-warn underline decoration-faint underline-offset-4">
              {t("in cabal #{n}: wallets the memory ties together →", { n: p.cabal })}
            </a>
          )}
          </div>
          {d && (
            <div className="mt-5 grid grid-cols-2 gap-px overflow-hidden rounded-[10px] border border-line bg-line sm:grid-cols-5">
              <Num k="launches · 48h" v={String(d.launches48h)} bad={d.launches48h >= 5} />
              <Num k="launches · 24h" v={String(d.launches24h)} />
              <Num k="dumped" v={String(d.dumped)} bad={d.dumped >= 2} />
              <Num k="usually dumps after" v={d.medianDumpMin === null ? "-" : t("{m} min", { m: d.medianDumpMin })} />
              <Num k="graduated" v={String(d.graduated)} />
            </div>
          )}
        </div>

        {d && (d.pattern || d.repeats?.length) && (
          <div className="x-pn p-3.5">
            <DevHabits h={d} />
          </div>
        )}

        {d && (
          <div className="grid grid-cols-[minmax(0,1fr)] gap-3 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
            <Box title="Its launches" note="last 48 hours · tap to x-ray">
              <div className="tabular-nums grid grid-cols-[minmax(0,1fr)_3rem_8rem] sm:grid-cols-[minmax(0,1fr)_4rem_4rem_11rem] gap-3 border-b border-line pb-2 text-[12px] text-faint">
                <span>{t("token")}</span>
                <span className="text-right">{t("buyers")}</span>
                <span className="hidden text-right sm:block">{t("first 5 s")}</span>
                <span className="text-right">{t("what happened")}</span>
              </div>
              <div className="max-h-[440px] overflow-auto">
                {d.launches.map((x) => (
                  <button key={x.mint} type="button" onClick={() => onToken(x.mint)} className="tabular-nums grid w-full grid-cols-[minmax(0,1fr)_3rem_8rem] sm:grid-cols-[minmax(0,1fr)_4rem_4rem_11rem] items-baseline gap-3 border-t border-line py-2 text-left text-[12px] transition first:border-t-0 hover:bg-night-raised">
                    <span className="truncate text-fg-2">
                      ${sym(x.symbol)} <span className="text-faint">· {VENUE[x.venue] ?? x.venue} · {agoTight(x.createdAt)}</span>
                    </span>
                    {/* a coin that graduated in its first second has its buyers in the pool: the curve saw one or none, which is not the count */}
                    <span className="text-right text-faint" title={x.graduated && x.buyers <= 1 ? t("Graduated in its first second: its buyers are in the pool, not counted here") : undefined}>{x.graduated && x.buyers <= 1 ? t("in pool") : x.buyers}</span>
                    <span className="hidden text-right text-faint sm:block">{x.early}</span>
                    {x.buyers === 0 && !x.graduated ? (
                      <span className="text-right text-faint">{t("nobody bought")}</span>
                    ) : (() => {
                      const o = launchOutcome(x);
                      return (
                        <span className="text-right leading-snug">
                          <span className={o.dumped ? "text-danger" : x.graduated ? "text-fg-2" : "text-dim"}>{o.head}</span>
                          {o.tail && <span className="block text-[12px] text-faint">{o.tail}</span>}
                        </span>
                      );
                    })()}
                  </button>
                ))}
              </div>
            </Box>
            <div className="space-y-3">
              <Box title="Who paid for this dev" note={chainName(wallet) === "Solana" ? "traced on Solana" : chainName(wallet)}>
                {!p.funding && <p className="text-[12px] font-normal text-dim">{t("Not traced yet. It is queued: open this again in a minute.")}</p>}
                {p.funding && !p.funding.funder && <p className="text-[12px] font-normal text-dim">{t("No funding transfer in the dev's recent history.")}</p>}
                {p.funding?.funder && (
                  <>
                    <div className="flex items-baseline justify-between gap-3 py-1">
                      <span className="text-[12px] font-normal text-faint">{t("funded by")}</span>
                      <WalletLink a={p.funding.funder} onWallet={onWallet} className="text-[12px] text-fg-2" />
                    </div>
                    <p className="mt-1 text-[12px] font-normal text-faint">
                      {p.funding.funderIsHot ? t("An exchange or a router: it funds everyone, so it ties no one together.") : p.funding.siblings.length ? t("It paid for {n} other devs too, with {d} dumps between them in two days.", { n: p.funding.siblings.length, d: p.funding.siblingDumped48h }) : t("It paid for no other dev the zoo traced.")}
                    </p>
                  </>
                )}
              </Box>
              <Box title="Wallets that keep buying its launches" note="in their first 5 seconds">
                {!d.regulars.length ? (
                  <p className="text-[12px] font-normal text-dim">{t("No wallet bought two or more of its launches in the first seconds.")}</p>
                ) : (
                  <>
                    <p className="mb-2 text-[12px] font-normal text-dim">{t("A wallet in the first seconds of most of one dev's launches is usually that dev's own.")}</p>
                    {d.regulars.map((r) => (
                      <div key={r.wallet} className="flex items-baseline justify-between gap-3 border-t border-line py-1.5 text-[12px] first:border-t-0">
                        <WalletLink a={r.wallet} onWallet={onWallet} className="text-fg-2" />
                        <span className={`tabular-nums ${r.launches >= Math.max(2, d.launches48h * 0.5) ? "text-danger" : "text-faint"}`}>{t("{n} of its {m} launches", { n: r.launches, m: d.launches48h })}</span>
                      </div>
                    ))}
                  </>
                )}
              </Box>
              {p.accounts.length > 0 && (
                <Box title="Accounts its tokens link to" note="from the tokens' metadata">
                  <p className="mb-2 text-[12px] font-normal text-dim">{t("Typed in by whoever launched the token: a lead to who is behind it, not proof.")}</p>
                  {p.accounts.map((a) => (
                    <div key={a.social.url} className="flex items-baseline justify-between gap-3 border-t border-line py-1.5 text-[12px] first:border-t-0">
                      <a href={a.social.url} target="_blank" rel="noopener noreferrer nofollow" className="truncate text-fg-2 hover:text-white">
                        {a.social.label} ↗
                      </a>
                      <span className={`tabular-nums shrink-0 ${a.fastDumps >= 2 ? "text-danger" : "text-faint"}`}>{t("{n} other launches · {d} fast dumps", { n: a.launches, d: a.fastDumps })}</span>
                    </div>
                  ))}
                </Box>
              )}
            </div>
          </div>
        )}

        <div className="grid grid-cols-[minmax(0,1fr)] gap-3 lg:grid-cols-2">
          {p.sniper && (
            <Box title="As a first-second buyer" note="last 48 hours">
              <div className="grid grid-cols-3 gap-px overflow-hidden rounded-[10px] border border-line bg-line">
                <Num k="launches sniped" v={String(p.sniper.snipes48h)} bad={p.sniper.snipes48h >= 10} />
                <Num k="sold out of" v={String(p.sniper.soldOut)} />
                <Num k="usually out after" v={secs(p.sniper.medianExitSec)} />
              </div>
              <p className="tabular-nums mb-1 mt-4 text-[11.5px] [&::first-letter]:uppercase text-faint">{t("whose launches it buys")}</p>
              {p.sniper.topCreators.map((c) => (
                <div key={c.creator} className="flex items-baseline justify-between gap-3 border-t border-line py-1.5 text-[12px] first:border-t-0">
                  <WalletLink a={c.creator} onWallet={onWallet} className="text-fg-2" />
                  <span className="tabular-nums text-faint">{c.launches === 1 ? t("1 launch") : t("{n} launches", { n: c.launches })}</span>
                </div>
              ))}
              <p className="tabular-nums mb-2 mt-4 text-[11.5px] [&::first-letter]:uppercase text-faint">{t("its latest snipes · tap to x-ray")}</p>
              <div className="flex flex-wrap gap-1.5">
                {p.sniper.recent.map((m) => (
                  <button key={m.mint} type="button" onClick={() => onToken(m.mint)} className="x-chip tabular-nums max-w-[10rem] truncate transition hover:text-white">
                    ${sym(m.symbol)}
                  </button>
                ))}
              </div>
            </Box>
          )}
          {(p.funded.creators.length > 0 || p.funded.hot) && (
            <Box title="Devs it paid for" note={chainName(wallet) === "Solana" ? "traced on Solana" : chainName(wallet)}>
              {p.funded.hot ? (
                <p className="text-[12px] font-normal text-dim">{t("An exchange or a router: it funds everyone, so it ties no one together.")}</p>
              ) : (
                p.funded.creators.map((c) => (
                  <div key={c.wallet} className="flex items-baseline justify-between gap-3 border-t border-line py-1.5 text-[12px] first:border-t-0">
                    <WalletLink a={c.wallet} onWallet={onWallet} className="text-fg-2" />
                    <span className={`tabular-nums ${c.dumped >= 1 ? "text-danger" : "text-faint"}`}>{t("{l} launched · {d} dumped", { l: c.launches48h, d: c.dumped })}</span>
                  </div>
                ))
              )}
            </Box>
          )}
        </div>
        <p className="tabular-nums text-center text-[12px] text-faint">
          {t("raw:")} <a href={`${NORTH}/v1/wallet/${wallet}`} className="underline decoration-faint underline-offset-4 hover:text-white">/v1/wallet/{short(wallet)}</a> · {t("Read from public chain data. Not financial advice.")}
        </p>
      </div>
    </motion.section>
  );
}
