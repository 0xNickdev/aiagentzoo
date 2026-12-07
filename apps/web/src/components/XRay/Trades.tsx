import { useEffect, useState } from "react";
import { t } from "../../i18n";
import { agoCompact, short } from "../../format";
import { usdShort } from "./Market";
import { openWallet } from "./shared";
import { useTrades, type Trade } from "./liveTrades";
import { Pn, type Ctx } from "./ui";

/** What the tape knows of a wallet, in a trader's words; red where it is the dev or a ring. */
const TAG: Record<Trade["tags"][number], { label: string; bad: boolean }> = {
  dev: { label: "dev", bad: true },
  bundle: { label: "bundle", bad: false },
  serial: { label: "serial sniper", bad: false },
  ring: { label: "sniper ring", bad: true },
};

/** Worst first: a phone shows only the first. */
const ORDER: Array<Trade["tags"][number]> = ["dev", "ring", "bundle", "serial"];

const solOf = (x: number) => (x >= 100 ? Math.round(x).toLocaleString("en-US") : x >= 1 ? x.toFixed(2) : x >= 0.01 ? x.toFixed(3) : x.toFixed(4));

/** The coin's last trades from our own chain stream, newest on top, about a second behind the chain. */
export function TradesSection({ r }: Ctx) {
  const s = useTrades(r.mint);
  // The ages move on their own.
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const iv = setInterval(() => setNow(Date.now()), 5_000);
    return () => clearInterval(iv);
  }, []);
  if (!s.on)
    return (
      <Pn span="x-s12" title={t("Trades")}>
        <p className="x-note">{t("Trades show here for coins on our own chain stream. This one's chart comes from GeckoTerminal, so its trades are not ours to list.")}</p>
      </Pn>
    );
  const buys = s.list.filter((x) => x.buy).length;
  return (
    <Pn span="x-s12" title={t("Trades")} meta={s.list.length ? t("last {n} · {b} buys, {s} sells · live", { n: s.list.length, b: buys, s: s.list.length - buys }) : t("live")}>
      {!s.list.length ? (
        <p className="x-note">{t("No trades in the last half hour. New ones show here as they land.")}</p>
      ) : (
        <div className="x-tbl x-trades" role="table" aria-label={t("Trades")}>
          <div className="x-trr x-trh" role="row">
            <span role="columnheader">{t("age")}</span>
            <span role="columnheader">{t("side")}</span>
            <span role="columnheader">SOL</span>
            <span role="columnheader">{t("cap")}</span>
            <span role="columnheader">{t("wallet")}</span>
          </div>
          {s.list.map((x, i) => (
            <div key={`${x.ts}-${x.wallet}-${i}`} className="x-trr" role="row">
              <span>{agoCompact(x.ts, Math.max(now, x.ts))}</span>
              <span className={x.buy ? "" : "x-d"}>{x.buy ? t("buy") : t("sell")}</span>
              <span className={x.buy ? "" : "x-d"}>{solOf(x.sol)}</span>
              <span>{s.rate ? usdShort(x.cap * s.rate) : `${Math.round(x.cap)} SOL`}</span>
              <span className="x-trw">
                <button type="button" className="x-link" onClick={() => openWallet(x.wallet)}>
                  <code>{short(x.wallet)}</code>
                </button>
                {[...x.tags].sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b)).map((g) => (
                  <i key={g} className={TAG[g].bad ? "x-d" : ""}>
                    {t(TAG[g].label)}
                  </i>
                ))}
              </span>
            </div>
          ))}
        </div>
      )}
    </Pn>
  );
}
