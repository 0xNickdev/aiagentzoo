import { useEffect, useState } from "react";
import { t } from "../../i18n";
import { picOf } from "../home/live";
import { NORTH } from "./shared";

export interface Found {
  mint: string;
  symbol: string;
  name: string;
  createdAt: number;
  capSol: number | null;
  venue: string | null;
  buyers: number;
}

const usd = (v: number) => (v >= 1e6 ? `$${(v / 1e6).toFixed(2)}M` : v >= 1e3 ? `$${(v / 1e3).toFixed(1)}K` : `$${Math.round(v)}`);
const age = (ms: number) => {
  const m = Math.max(0, (Date.now() - ms) / 60_000);
  return m < 60 ? `${Math.round(m)}m` : m < 48 * 60 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`;
};

/** Coins matching a typed ticker, from the node: live ones with their cap, then older ones from the long memory. */
export function useTickerSearch(q: string): { coins: Found[]; solUsd: number | null; busy: boolean } {
  const [res, setRes] = useState<{ coins: Found[]; solUsd: number | null }>({ coins: [], solUsd: null });
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const k = q.trim().replace(/^\$/, "");
    // An address or a link is not a ticker.
    if (!NORTH || !k || k.length > 24 || /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(k) || /^0x/i.test(k) || k.includes("/")) {
      setRes({ coins: [], solUsd: null });
      return;
    }
    const ac = new AbortController();
    setBusy(true);
    const id = setTimeout(() => {
      fetch(`${NORTH}/v1/chain/search?q=${encodeURIComponent(k)}`, { signal: ac.signal })
        .then((r) => (r.ok ? r.json() : null))
        .then((j: { coins?: Found[]; solUsd?: number | null } | null) => setRes({ coins: j?.coins ?? [], solUsd: j?.solUsd ?? null }))
        .catch(() => {})
        .finally(() => setBusy(false));
    }, 180);
    return () => {
      clearTimeout(id);
      ac.abort();
    };
  }, [q]);
  return { ...res, busy };
}

/** The list under the search box: arrow keys move, Enter or a click opens the coin. */
export function TickerList({ coins, solUsd, active, onPick, onHover }: { coins: Found[]; solUsd: number | null; active: number; onPick: (mint: string) => void; onHover: (i: number) => void }) {
  if (!coins.length) return null;
  return (
    <ul className="x-found" role="listbox" aria-label={t("Coins with this ticker")}>
      {coins.map((c, i) => (
        <li key={c.mint} role="option" aria-selected={i === active}>
          <button type="button" className={i === active ? "on" : ""} onMouseEnter={() => onHover(i)} onMouseDown={(e) => e.preventDefault()} onClick={() => onPick(c.mint)}>
            <Pic mint={c.mint} symbol={c.symbol} venue={c.venue} />
            <span className="x-fn">
              <b>${c.symbol}</b>
              <span>{c.name}</span>
            </span>
            <span className="x-fm">
              {c.capSol != null && solUsd && c.capSol * solUsd >= 100 ? usd(c.capSol * solUsd) : ""}
              <small>
                {age(c.createdAt)}
                {c.buyers ? ` · ${c.buyers} ${t("buyers")}` : ""}
              </small>
            </span>
            <code>
              {c.mint.slice(0, 4)}…{c.mint.slice(-4)}
            </code>
          </button>
        </li>
      ))}
    </ul>
  );
}

function Pic({ mint, symbol, venue }: { mint: string; symbol: string; venue: string | null }) {
  const [bad, setBad] = useState(false);
  const src = picOf(mint, undefined, venue ?? undefined);
  return src && !bad ? <img src={src} alt="" width={28} height={28} loading="lazy" onError={() => setBad(true)} /> : <span className="x-fl">{symbol.slice(0, 1).toUpperCase()}</span>;
}
