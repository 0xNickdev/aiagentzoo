import { useEffect, useState } from "react";
import { t } from "../i18n";
import { Panel } from "./site/Panel";

/**
 * The crowd signal on /radar: launches whose early buyers are seasoned retail traders rather than farm wallets
 * (north's crowd.ts), live for holders and an hour late for everyone else, with how each coin moved since.
 */
interface CrowdSignal {
  mint: string;
  symbol: string;
  at: number;
  capAtSignal: number;
  crowd: { early: number; experienced: number; losers: number; share: number | null };
  capNow: number | null;
  xNow: number | null;
  outcome?: { peakCap: number; peakX: number; graduated: boolean };
}
interface CrowdBody {
  access: "live" | "delayed";
  delayMin: number;
  book: { wallets: number; builtAt: number | null };
  stats: { graded: number; x2Pct: number | null; x3Pct: number | null; graduatedPct: number | null };
  solUsd: number | null;
  signals: CrowdSignal[];
}
type Guardian = { publicKey: string; message: string; signature: string } | null;

const ago = (ms: number) => {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.round(s / 60)}m` : s < 86_400 ? `${Math.round(s / 3600)}h` : `${Math.round(s / 86_400)}d`;
};
const times = (v: number | null | undefined) => (v == null ? "-" : `${v >= 10 ? Math.round(v) : v.toFixed(1)}x`);

export default function CrowdSignals({ north, guardian }: { north: string; guardian: Guardian }) {
  const [data, setData] = useState<CrowdBody | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    const load = () =>
      fetch(`${north}/v1/radar/crowd`, guardian ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ guardian }) } : undefined)
        .then(async (r) => {
          if (!r.ok && r.status !== 403) throw new Error(String(r.status));
          return (await r.json()) as CrowdBody;
        })
        .then((b) => {
          if (!live) return;
          setData(b);
          setFailed(false);
        })
        .catch(() => live && setFailed(true));
    void load();
    const h = window.setInterval(() => document.visibilityState === "visible" && void load(), 15_000);
    return () => {
      live = false;
      window.clearInterval(h);
    };
  }, [north, guardian?.signature]); // eslint-disable-line react-hooks/exhaustive-deps

  const usd = (v: number | null | undefined) => {
    if (v == null) return "-";
    const d = data?.solUsd ? v * data.solUsd : null;
    return d == null ? `${Math.round(v)} SOL` : d >= 1e6 ? `$${(d / 1e6).toFixed(1)}M` : `$${(d / 1e3).toFixed(d >= 1e5 ? 0 : 1)}k`;
  };
  const st = data?.stats;
  return (
    <Panel
      title={t("Crowd signal")}
      meta={data ? (data.access === "live" ? t("live") : t("an hour late: live for holders")) : undefined}
      className="lg:col-span-12"
      bodyClass="p-0"
    >
      <div className="grid gap-4 border-b border-line p-4 lg:grid-cols-12">
        <p className="max-w-[64ch] text-[14px] leading-[1.6] text-fg-2 lg:col-span-8">
          {t(
            "At minute five, who is buying: it fires when most of a launch's seasoned early buyers usually lose. Its first days in the Lab looked good (30 Nov-2 Dec: +14% a trade after costs on 33 trades); since 3 Dec it has lost (-24% a trade on 29 trades, 4 Dec partly graded). The reason, found 5 Dec: in most firings 85-98% of those early buyers are the same few hundred wallets, buying run after run of relaunched famous-name tickers. That is a farm's volume, not retail demand. It stays on the record as a label, not a reason to buy.",
          )}
        </p>
        <dl className="grid grid-cols-3 gap-3 text-[12px] lg:col-span-4">
          <div>
            <dt className="text-dim">{t("Graded")}</dt>
            <dd className="mt-1 text-[18px] font-medium tabular-nums text-white">{st ? st.graded : "-"}</dd>
          </div>
          <div>
            <dt className="text-dim">{t("Doubled")}</dt>
            <dd className="mt-1 text-[18px] font-medium tabular-nums text-white">{st?.x2Pct == null ? "-" : `${st.x2Pct}%`}</dd>
          </div>
          <div>
            <dt className="text-dim">{t("Graduated")}</dt>
            <dd className="mt-1 text-[18px] font-medium tabular-nums text-white">{st?.graduatedPct == null ? "-" : `${st.graduatedPct}%`}</dd>
          </div>
        </dl>
      </div>
      {failed && !data ? (
        <p className="px-3.5 py-8 text-center text-[12.5px] text-faint">{t("The crowd signal did not answer. Try again in a minute.")}</p>
      ) : data && !data.signals.length ? (
        <p className="px-3.5 py-8 text-center text-[12.5px] leading-[1.55] text-faint">
          {data.book.wallets ? t("No crowd signal yet this week.") : t("The wallet book is being built from our ledger: the first signals come within the hour.")}
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-left text-[12.5px]">
            <thead className="text-[11.5px] text-faint">
              <tr className="border-b border-line">
                <th className="px-3.5 py-2 font-normal">{t("Coin")}</th>
                <th className="px-3.5 py-2 font-normal">{t("Signal")}</th>
                <th className="px-3.5 py-2 text-right font-normal">{t("Seasoned retail")}</th>
                <th className="px-3.5 py-2 text-right font-normal">{t("Cap at signal")}</th>
                <th className="px-3.5 py-2 text-right font-normal">{t("Highest after")}</th>
                <th className="px-3.5 py-2 text-right font-normal">{t("Now")}</th>
              </tr>
            </thead>
            <tbody className="tabular-nums">
              {(data?.signals ?? []).slice(0, 100).map((s) => (
                <tr key={s.mint} className="border-b border-line last:border-0">
                  <td className="px-3.5 py-2">
                    <a href={`/xray?mint=${s.mint}`} className="font-medium text-white hover:underline">
                      ${s.symbol || s.mint.slice(0, 4)}
                    </a>
                  </td>
                  <td className="px-3.5 py-2 text-dim">{t("{a} ago", { a: ago(s.at) })}</td>
                  <td className="px-3.5 py-2 text-right text-fg-2">{t("{l} of {e}", { l: s.crowd.losers, e: s.crowd.experienced })}</td>
                  <td className="px-3.5 py-2 text-right text-fg-2">{usd(s.capAtSignal)}</td>
                  <td className="px-3.5 py-2 text-right text-fg-2">{s.outcome ? `${usd(s.outcome.peakCap)} · ${times(s.outcome.peakX)}` : "-"}</td>
                  <td className="px-3.5 py-2 text-right text-fg-2">{s.capNow == null ? "-" : `${usd(s.capNow)} · ${times(s.xNow)}`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}
