import { t } from "../../i18n";
import { chainOf } from "../../chain";
import type { XRayReport } from "./types";

export type TraceLine = { text: string; tone: "d" | "w" | "n" };

/**
 * What the funding trace found, said in a line or two before any map: who paid the dev and what else that wallet paid
 * for, and whether the first buyers share a payer. An exchange is a dead end and is called one. Nothing traced: nothing said.
 */
export function traceLines(r: XRayReport): TraceLine[] {
  const out: TraceLine[] = [];
  if (chainOf(r.mint) !== "solana") return [{ text: t("Wallet funding is traced on Solana only."), tone: "n" }];
  const f = r.funding;
  if (!f) out.push({ text: t("Who paid the dev is not traced yet. It is queued: open this again in a minute."), tone: "n" });
  else {
    if (!f.funder) out.push({ text: t("No funding transfer found in the dev wallet's recent history."), tone: "n" });
    else if (f.funderService) out.push({ text: t("The dev was paid by the {x} launcher, as every {x} creator is: it ties no one together.", { x: f.funderService }), tone: "n" });
    else if (f.funderIsHot && f.funderLabel) out.push({ text: t("The dev's SOL came out of {x}: a dead end. An exchange pays everyone, so it names no one.", { x: f.funderLabel }), tone: "n" });
    else if (f.funderIsHot) out.push({ text: t("The dev's SOL came from an exchange or a router: a dead end. It pays everyone, so it names no one."), tone: "n" });
    else if (f.siblingsTraced === false) out.push({ text: t("The dev's funder is known; who else it paid is not traced yet."), tone: "n" });
    else if (!f.siblings.length) out.push({ text: t("The wallet that paid the dev paid no other creator we saw."), tone: "n" });
    else if (f.siblingDumped48h > 0)
      out.push({ text: t("The dev's SOL came from a wallet that paid {n} other creators: {l} launches, {d} dumped in 48 h.", { n: f.siblings.length, l: f.siblingLaunches48h, d: f.siblingDumped48h }), tone: "d" });
    else if (f.siblingLaunches48h > 0) out.push({ text: t("The dev's SOL came from a wallet that paid {n} other creators: {l} launches in 48 h, none dumped yet.", { n: f.siblings.length, l: f.siblingLaunches48h }), tone: "w" });
    else out.push({ text: t("The wallet that paid the dev paid {n} other creators too; none of them launched in the last 48 h.", { n: f.siblings.length }), tone: "w" });
  }
  const groups = r.bundle?.funding?.groups ?? [];
  const top = groups.reduce((m, g) => Math.max(m, g.wallets.length), 0);
  if (top >= 2) out.push({ text: t("{k} of the launch bundle wallets were paid by one wallet.", { k: top }), tone: top >= 3 ? "d" : "w" });
  return out;
}
