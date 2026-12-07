import { useCallback, useEffect, useState } from "react";
import { t } from "../i18n";

/**
 * Radar webhooks for holders: register an https URL and every signal is POSTed to it, signed. The secret shows once.
 * Talks to north's /v1/radar/webhooks with the wallet session the radar page already holds.
 */
interface Hook {
  id: string;
  url: string;
  events: string[];
  createdAt: number;
  fails: number;
  off: boolean;
  lastOkAt: number | null;
  lastError: string | null;
}
type Guardian = { publicKey: string; message: string; signature: string };

const VERIFY = `// Node: check a delivery before trusting it
import { createHmac, timingSafeEqual } from "node:crypto";
const [t, v1] = req.headers["x-zoo-signature"].split(",").map((p) => p.slice(p.indexOf("=") + 1));
const want = createHmac("sha256", process.env.ZOO_WEBHOOK_SECRET).update(t + "." + rawBody).digest("hex");
const ok = Math.abs(Date.now() / 1000 - Number(t)) < 300 && timingSafeEqual(Buffer.from(v1), Buffer.from(want));`;

export default function RadarWebhooks({ north, guardian }: { north: string; guardian: Guardian }) {
  const [hooks, setHooks] = useState<Hook[] | null>(null);
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const call = useCallback(
    async (body: Record<string, unknown>) => {
      const r = await fetch(`${north}/v1/radar/webhooks`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ guardian, ...body }) }).catch(() => null);
      const j = (await r?.json().catch(() => null)) as Record<string, unknown> | null;
      return { ok: Boolean(r?.ok), j };
    },
    [north, guardian],
  );
  const load = useCallback(async () => {
    const { ok, j } = await call({ action: "list" });
    if (ok) setHooks((j?.hooks as Hook[]) ?? []);
  }, [call]);
  useEffect(() => {
    void load();
  }, [load]);

  const add = async () => {
    setBusy(true);
    setNote(null);
    const { ok, j } = await call({ action: "add", url: url.trim() });
    setBusy(false);
    if (!ok) return setNote({ ok: false, text: String(j?.error ?? t("Could not add it")) });
    setSecret(String(j?.secret ?? ""));
    setUrl("");
    void load();
  };
  const ping = async (id: string) => {
    const { j } = await call({ action: "ping", id });
    setNote(j?.ok ? { ok: true, text: t("Test delivered: your URL answered {s}", { s: String(j?.status) }) } : { ok: false, text: t("Test failed: {e}", { e: String(j?.error ?? j?.status ?? "no answer") }) });
    void load();
  };
  const remove = async (id: string) => {
    await call({ action: "remove", id });
    void load();
  };

  return (
    <details className="group rounded-[12px] border border-line bg-night-surface lg:col-span-12">
      <summary className="flex cursor-pointer list-none flex-wrap items-baseline gap-x-3 gap-y-1 px-4 py-3.5 [&::-webkit-details-marker]:hidden">
        <span className="text-[14px] font-medium tracking-[-0.02em] text-white">{t("Webhooks")}</span>
        <span className="text-[12px] text-dim">{t("every signal POSTed to your server the moment it fires, signed")}</span>
        <span className="ml-auto text-[12px] text-dim group-open:hidden">{t("Show")}</span>
        <span className="ml-auto hidden text-[12px] text-dim group-open:inline">{t("Hide")}</span>
      </summary>
      <div className="grid gap-5 border-t border-line p-4 lg:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-3">
          <label className="text-[12px] text-dim" htmlFor="hook-url">
            {t("Your https endpoint")}
          </label>
          <div className="flex gap-2">
            <input
              id="hook-url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://your-bot.example.com/zoo"
              spellCheck={false}
              className="h-9 min-w-0 flex-1 rounded-[7px] border border-line-2 bg-night px-3 font-mono text-[12.5px] text-white placeholder:text-faint focus:border-white focus:outline-none"
            />
            <button type="button" disabled={busy || !url.trim()} onClick={() => void add()} className="btn-primary h-9 shrink-0 rounded-[7px] px-3.5 text-[12.5px] font-medium disabled:opacity-40">
              {busy ? t("Adding…") : t("Add")}
            </button>
          </div>
          {secret && (
            <div className="rounded-[8px] border border-white/60 bg-night p-3 text-[12px] text-fg-2">
              <p className="mb-2 text-white">{t("Your signing secret. It is shown once: keep it with your bot.")}</p>
              <div className="flex items-center gap-2">
                <code className="min-w-0 flex-1 truncate font-mono text-white">{secret}</code>
                <button type="button" className="shrink-0 text-dim hover:text-white" onClick={() => void navigator.clipboard?.writeText(secret)}>
                  {t("Copy")}
                </button>
              </div>
            </div>
          )}
          {note && <p className={`text-[12.5px] ${note.ok ? "text-fg-2" : "text-danger"}`}>{note.text}</p>}
          <div className="border-t border-line">
            {hooks === null ? (
              <p className="py-3 text-[12.5px] text-faint">{t("Reading your webhooks…")}</p>
            ) : hooks.length === 0 ? (
              <p className="py-3 text-[12.5px] text-faint">{t("No webhook yet. Up to two per wallet.")}</p>
            ) : (
              hooks.map((h) => (
                <div key={h.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line py-2.5 text-[12.5px] last:border-0">
                  <span className={`size-1.5 shrink-0 rounded-full ${h.off ? "bg-danger" : h.fails ? "bg-warn" : "bg-white"}`} aria-hidden="true" />
                  <span className="min-w-0 flex-1 truncate font-mono text-fg-2">{h.url}</span>
                  <span className="basis-full pl-[18px] text-faint sm:basis-auto sm:pl-0">{h.off ? t("off after failures") : h.lastError ? t("last: {e}", { e: h.lastError }) : h.lastOkAt ? t("delivering") : t("waiting for a signal")}</span>
                  <button type="button" className="ml-[18px] text-dim hover:text-white sm:ml-0" onClick={() => void ping(h.id)}>
                    {t("Send a test")}
                  </button>
                  <button type="button" className="text-dim hover:text-danger" onClick={() => void remove(h.id)}>
                    {t("Remove")}
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
        <div className="min-w-0 text-[12.5px] leading-[1.6] text-fg-2">
          <p>{t("Events: radar.candidate at minute five, radar.confirmed at minute twenty, and token.cto when DexScreener approves a community takeover of a coin whose dev sold out. The body carries the mint, ticker, cap in SOL and dollars, the reasons, the label and an X-Ray link.")}</p>
          <p className="mt-2">{t("Beside them, the X-Ray's lines at that moment: section (new, soon or migrated), verdict, score and its reasons, odds with each line above the cap (above), and facts: buyers, dev sold, bundlers, first-second wallets, top 5, churn and artificialVolume.")}</p>
          <p className="mt-2">{t("Without a webhook: GET /v1/chain/odds/<mint> for a coin's odds now, and /v1/chain/feed/live?sections=new,soon,migrated for the feed's boards as server-sent events, every row labelled with its section. Both on north.zooaiagency.com, free.")}</p>
          <p className="mt-2">{t("Each delivery has x-zoo-signature: t=<seconds>,v1=HMAC-SHA256(secret, t + \".\" + body). Reject it when the signature does not match or t is older than five minutes. A webhook that fails 20 times in a row is switched off; a test turns it back on.")}</p>
          <pre className="mt-3 overflow-x-auto rounded-[8px] border border-line bg-night p-3 font-mono text-[11.5px] leading-[1.55] text-fg-3">{VERIFY}</pre>
        </div>
      </div>
    </details>
  );
}
