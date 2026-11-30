import { useCallback, useEffect, useState } from "react";
import { t } from "../i18n";
import { balanceOf, decimalsOf, FEE_BPS, feeLamports, landed, quote, SOL_MINT, swap, swapEnabled, type Quote } from "../swap";
import { walletProvider } from "../zoo";
import { SOLSCAN_URL } from "../links";
import FundAnyChain from "./FundAnyChain";

/**
 * Buy or sell the coin under its verdict, through Jupiter, signed by the reader's own wallet. A fee of FEE_BPS of
 * the SOL side goes to the zoo's treasury in the same transaction; a tenth of it buys $ZOOAGENCY back.
 */
export default function Swap({ mint, symbol }: { mint: string; symbol: string }) {
  const [side, setSide] = useState<"buy" | "sell">("buy");
  const [amount, setAmount] = useState("0.1");
  const [q, setQ] = useState<Quote | null>(null);
  const [dec, setDec] = useState(6);
  const [wallet, setWallet] = useState<string | null>(walletProvider()?.publicKey?.toString() ?? null);
  const [balance, setBalance] = useState<number | null>(null);
  const [solBalance, setSolBalance] = useState<number | null>(null);
  const [busy, setBusy] = useState<"quote" | "sign" | "wait" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ sig: string; state: "confirmed" | "failed" | "unknown" | "sent" } | null>(null);
  const [funded, setFunded] = useState(0);
  // Slippage in basis points: the reader's last choice, kept in this browser; 3% until they pick.
  const [slip, setSlipState] = useState<number>(() => {
    try {
      const v = Number(localStorage.getItem("zoo:slippageBps"));
      return v >= 10 && v <= 5_000 ? v : 300;
    } catch {
      return 300;
    }
  });
  const [slipOpen, setSlipOpen] = useState(false);
  const setSlip = (bps: number) => {
    const v = Math.min(5_000, Math.max(10, Math.round(bps)));
    setSlipState(v);
    try {
      localStorage.setItem("zoo:slippageBps", String(v));
    } catch {
      /* private window: kept for this page only */
    }
  };

  const inMint = side === "buy" ? SOL_MINT : mint;
  const outMint = side === "buy" ? mint : SOL_MINT;
  const sym = symbol.replace(/^\$/, "") || "token";

  useEffect(() => {
    void decimalsOf(mint).then(setDec).catch(() => null);
  }, [mint]);
  useEffect(() => {
    if (!wallet) return void (setBalance(null), setSolBalance(null));
    void balanceOf(wallet, inMint).then(setBalance).catch(() => setBalance(null));
    void balanceOf(wallet, SOL_MINT).then(setSolBalance).catch(() => setSolBalance(null));
  }, [wallet, inMint, done, funded]);

  // A fresh quote whenever the side or the amount changes, a moment after typing stops.
  useEffect(() => {
    const n = Number(amount);
    setQ(null);
    setError(null);
    if (!Number.isFinite(n) || n <= 0) return;
    const raw = BigInt(Math.round(n * 10 ** (side === "buy" ? 9 : dec)));
    const id = setTimeout(() => {
      setBusy("quote");
      quote(inMint, outMint, raw, slip)
        .then((r) => setQ(r))
        .catch((e: Error) => setError(e.message))
        .finally(() => setBusy(null));
    }, 350);
    return () => clearTimeout(id);
  }, [amount, side, inMint, outMint, dec, slip]);

  const fmt = (raw: string, d: number) => {
    const v = Number(raw) / 10 ** d;
    return v >= 1000 ? v.toLocaleString("en-US", { maximumFractionDigits: 0 }) : v.toLocaleString("en-US", { maximumFractionDigits: v >= 1 ? 3 : 5 });
  };

  const connect = async () => {
    const p = walletProvider();
    if (!p) {
      window.open("https://phantom.com/download", "_blank", "noopener");
      return setError(t("Install a Solana wallet such as Phantom, Jupiter or Solflare, then try again."));
    }
    try {
      const { publicKey } = await p.connect();
      setWallet(publicKey.toString());
    } catch (e) {
      setError((e as Error).message || t("Connection was cancelled."));
    }
  };

  const go = async () => {
    if (!q) return;
    if (!wallet) return void connect();
    setError(null);
    setDone(null);
    try {
      setBusy("sign");
      const { signature } = await swap(q, wallet);
      setDone({ sig: signature, state: "sent" });
      setBusy("wait");
      const state = await landed(signature);
      setDone({ sig: signature, state });
    } catch (e) {
      setError((e as Error).message || t("The wallet did not sign."));
    } finally {
      setBusy(null);
    }
  };

  // SOL just arrived from another chain: fill the buy with it, keeping a little for the network fee.
  const onFunded = useCallback((sol: number) => {
    setSide("buy");
    setAmount(String(Math.max(0, Math.floor((sol - 0.006) * 1000) / 1000)));
    setFunded((n) => n + 1);
  }, []);

  if (!swapEnabled()) return null;
  const fee = q ? Number(feeLamports(q)) / 1e9 : 0;
  // What the wallet must hold: the SOL spent (buys) plus about 0.004 SOL for network fees and the token account.
  const need = side === "buy" ? Number(amount) + 0.004 : 0.004;
  const short = wallet !== null && balance !== null && (side === "buy" ? balance < need : balance < Number(amount));
  const solShort = side === "sell" && wallet !== null && solBalance !== null && solBalance < 0.004;
  const tab = (k: "buy" | "sell", label: string) => (
    <button key={k} type="button" onClick={() => setSide(k)} role="radio" aria-checked={side === k} className={`flex-1 rounded-[6px] py-[5px] text-center text-[12px] transition ${side === k ? "bg-night-raised text-white shadow-[inset_0_0_0_1px_#232c27]" : "text-dim hover:text-white"}`}>
      {label}
    </button>
  );
  return (
    <div className="mt-3.5 min-w-0 max-w-full border-t border-line pt-3">
      <p className="text-[11.5px] text-faint">{t("trade it here")}</p>
      <div role="radiogroup" className="mt-2 flex gap-0.5 rounded-[9px] border border-line bg-night p-[3px]">{[tab("buy", t("Buy")), tab("sell", t("Sell"))]}</div>
      <div className="mt-2 flex h-9 items-center gap-2 rounded-[8px] border border-line-2 bg-night px-3 focus-within:border-faint">
        <input
          inputMode="decimal"
          size={1}
          value={amount}
          onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))}
          aria-label={side === "buy" ? t("SOL to spend") : t("{s} to sell", { s: sym })}
          className="tabular-nums w-full min-w-0 flex-1 bg-transparent text-[14px] text-white outline-none"
        />
        <span className="max-w-[40%] truncate text-[12px] text-dim">{side === "buy" ? "SOL" : sym}</span>
      </div>
      {side === "buy" ? (
        <div className="mt-1.5 flex gap-1.5">
          {["0.1", "0.5", "1"].map((v) => (
            <button key={v} type="button" onClick={() => setAmount(v)} className="tabular-nums rounded-[5px] border border-line-2 bg-night-raised px-2 py-px text-[11.5px] text-dim transition hover:border-faint hover:text-white">
              {v}
            </button>
          ))}
          {balance !== null && <span className="tabular-nums ml-auto self-center truncate text-[11.5px] text-faint">{t("balance {n}", { n: balance.toLocaleString("en-US", { maximumFractionDigits: 3 }) })}</span>}
        </div>
      ) : (
        balance !== null && (
          <div className="mt-1.5 flex gap-1.5">
            {[25, 50, 100].map((p) => (
              <button key={p} type="button" onClick={() => setAmount(String(Math.floor((balance * p) / 100 * 10 ** dec) / 10 ** dec))} className="tabular-nums rounded-[5px] border border-line-2 bg-night-raised px-2 py-px text-[11.5px] text-dim transition hover:border-faint hover:text-white">
                {p}%
              </button>
            ))}
            <span className="tabular-nums ml-auto self-center truncate text-[11.5px] text-faint">{t("balance {n}", { n: balance.toLocaleString("en-US", { maximumFractionDigits: 0 }) })}</span>
          </div>
        )
      )}
      <div className="mt-2 flex items-center gap-1.5 text-[11.5px]">
        <button type="button" onClick={() => setSlipOpen(!slipOpen)} aria-expanded={slipOpen} className="tabular-nums text-faint transition hover:text-white">
          {t("Slippage {p}%", { p: (slip / 100).toString() })} {slipOpen ? "▴" : "▾"}
        </button>
        {slipOpen && (
          <span className="ml-auto flex items-center gap-1">
            {[100, 300, 1000, 2500].map((b) => (
              <button key={b} type="button" onClick={() => setSlip(b)} className={`tabular-nums rounded-[5px] border px-2 py-px transition ${slip === b ? "border-white text-white" : "border-line-2 bg-night-raised text-dim hover:border-faint hover:text-white"}`}>
                {b / 100}%
              </button>
            ))}
            <input
              inputMode="decimal"
              aria-label={t("Custom slippage, percent")}
              placeholder={t("custom")}
              className="tabular-nums w-[64px] rounded-[5px] border border-line-2 bg-night px-1.5 py-px text-white outline-none placeholder:text-faint focus:border-faint"
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  const v = Number((e.target as HTMLInputElement).value.replace(",", "."));
                  if (v > 0) setSlip(v * 100);
                }
              }}
              onBlur={(e) => {
                const v = Number(e.target.value.replace(",", "."));
                if (v > 0) setSlip(v * 100);
              }}
            />
          </span>
        )}
      </div>
      {slip >= 1500 && <p className="mt-1 text-[11.5px] leading-relaxed text-warn">{t("High slippage: a bot can buy ahead of you and sell into your order for up to {p}% of it.", { p: (slip / 100).toString() })}</p>}
      {side === "buy" && <FundAnyChain wallet={wallet} onConnect={() => void connect()} onFunded={onFunded} />}
      <div className="tabular-nums mt-2 min-h-[2.6em] text-[12px] leading-relaxed text-dim">
        {busy === "quote" && t("quoting…")}
        {q && busy !== "quote" && (
          <>
            <span className="text-fg-2">
              {t("you get about {n} {s}", { n: fmt(q.outAmount, side === "buy" ? dec : 9), s: side === "buy" ? sym : "SOL" })}
            </span>
            {" · "}
            {t("fee {p}% ({n} SOL)", { p: (FEE_BPS / 100).toString(), n: fee.toLocaleString("en-US", { maximumFractionDigits: 5 }) })}
            {Number(q.priceImpactPct) >= 0.02 && <span className="text-danger">{" · "}{t("price impact {p}%", { p: (Number(q.priceImpactPct) * 100).toFixed(1) })}</span>}
          </>
        )}
      </div>
      <button
        type="button"
        onClick={() => void go()}
        disabled={!q || busy === "sign" || busy === "wait" || short || solShort}
        className="mt-1 w-full flex h-9 items-center justify-center rounded-[8px] bg-lit px-4 text-[12.5px] font-medium text-lit-ink transition hover:bg-lit-hover disabled:cursor-not-allowed disabled:opacity-40"
      >
        {!wallet ? t("Connect wallet to trade") : busy === "sign" ? t("Sign in your wallet…") : busy === "wait" ? t("Landing…") : side === "buy" ? t("Buy {s}", { s: sym }) : t("Sell {s}", { s: sym })}
      </button>
      {short && side === "buy" && <p className="mt-2 text-[12px] leading-relaxed text-danger">{t("Not enough SOL: this needs about {n} SOL with fees, the wallet has {b}.", { n: need.toFixed(3), b: (balance ?? 0).toFixed(4) })}</p>}
      {short && side === "sell" && <p className="mt-2 text-[12px] leading-relaxed text-danger">{t("The wallet holds less {s} than that.", { s: sym })}</p>}
      {solShort && !short && <p className="mt-2 text-[12px] leading-relaxed text-danger">{t("Keep about 0.004 SOL for the network fee.")}</p>}
      {error && !short && !solShort && <p className="mt-2 text-[12px] leading-relaxed text-danger">{error}</p>}
      {done && (
        <p className="mt-2 text-[12px] leading-relaxed text-dim">
          {done.state === "confirmed" ? t("Landed.") : done.state === "failed" ? t("The transaction failed on chain.") : done.state === "sent" ? t("Sent, waiting for the chain…") : t("Sent; the chain has not confirmed it yet.")}{" "}
          <a href={`${SOLSCAN_URL}/tx/${done.sig}`} target="_blank" rel="noopener noreferrer" className="underline decoration-faint underline-offset-4 hover:text-white">
            Solscan ↗
          </a>
        </p>
      )}
      <p className="mt-2 text-[11.5px] leading-relaxed text-faint">{t("Routed by Jupiter, signed by your wallet, nothing held by us. {p}% fee: a tenth buys $ZOOAGENCY back, the rest runs the zoo. Not financial advice.", { p: (FEE_BPS / 100).toString() })}</p>
    </div>
  );
}
