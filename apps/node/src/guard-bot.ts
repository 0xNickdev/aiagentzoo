import type { StateStore } from "@aiagentzoo/sdk";
import { type GuardAlert, type GuardMemo, type GuardState, guardStep } from "./chain/guard.ts";

/**
 * Guard in the bot: a chat gives a wallet, the bot reads what it holds and tells the chat when the people who can
 * sink one of those coins start leaving (see chain/guard.ts). Read only: the address is all it needs, no keys.
 * Off unless ZOO_GUARD=1: it messages people unasked-for moments, so it ships dark until the owner says go.
 */

export const guardOn = () => process.env.ZOO_GUARD === "1";

const KEY = "tg:guard";
/** Coins of one wallet watched at once: the ones the tape follows, in the order the chain listed them. */
export const GUARD_COINS_MAX = 10;
const HOLDINGS_EVERY_MS = 2 * 60_000;
const TICK_EVERY_MS = 20_000;

type Holding = { mint: string; symbol: string; amount: number };

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const ICON = { 1: "🟡", 2: "🟠", 3: "🔴" } as const;

/** One message per coin and round, worst news first. */
export function guardMessage(s: Pick<GuardState, "symbol" | "mint">, alerts: GuardAlert[]): string {
  const sorted = [...alerts].sort((a, b) => b.level - a.level);
  return [`${ICON[sorted[0]!.level]} <b>$${esc(s.symbol)}</b> · in your wallet`, ...sorted.map((a) => esc(a.text)), `<code>${s.mint}</code>`].join("\n");
}

export interface GuardDeps {
  store: StateStore;
  north: <T>(path: string) => Promise<T | null>;
  send: (chat: number, text: string, keyboard?: Array<Array<{ text: string; url?: string; callback_data?: string }>>) => Promise<unknown>;
  log: (m: string) => void;
}

export function makeGuard(d: GuardDeps) {
  const memos = new Map<string, GuardMemo>();
  const held = new Map<number, { at: number; coins: Holding[] }>();
  let lastTick = 0;

  const chats = async () => (await d.store.get<Record<string, string>>(KEY)) ?? {};

  const holdings = async (chat: number, wallet: string, now: number): Promise<Holding[] | null> => {
    const h = held.get(chat);
    if (h && now - h.at < HOLDINGS_EVERY_MS) return h.coins;
    const r = await d.north<{ followed: Holding[]; other: number }>(`/v1/chain/guard/wallet/${wallet}`);
    if (!r) return h?.coins ?? null;
    const coins = r.followed.slice(0, GUARD_COINS_MAX);
    held.set(chat, { at: now, coins });
    // A coin sold out of the wallet is forgotten: if it comes back, it starts from a fresh look.
    for (const k of memos.keys()) if (k.startsWith(`${chat}:`) && !coins.some((c) => k === `${chat}:${c.mint}`)) memos.delete(k);
    return coins;
  };

  /** /guard <wallet> starts, /guard off stops. Answers with what it will watch. */
  const command = async (chat: number, arg: string, address: string | undefined): Promise<void> => {
    const all = await chats();
    if (arg.trim().toLowerCase() === "off") {
      delete all[String(chat)];
      await d.store.set(KEY, all);
      held.delete(chat);
      for (const k of memos.keys()) if (k.startsWith(`${chat}:`)) memos.delete(k);
      return void d.send(chat, "Guard is off.");
    }
    const wallet = address ?? all[String(chat)];
    if (!wallet) return void d.send(chat, "Send /guard with your wallet address. Read only: the address is all it needs, never a key.");
    held.delete(chat);
    const coins = await holdings(chat, wallet, Date.now());
    if (coins === null) return void d.send(chat, "Could not read that wallet from the chain just now. Try again in a minute.");
    all[String(chat)] = wallet;
    await d.store.set(KEY, all);
    const lines = coins.length
      ? [`<b>Guarding ${coins.length} coin${coins.length === 1 ? "" : "s"}</b> in ${wallet.slice(0, 4)}…${wallet.slice(-4)}:`, ...coins.map((c) => `· $${esc(c.symbol)}`)]
      : ["<b>Guard is on</b>, but none of the coins in this wallet are on the tape we follow (pump.fun, LaunchLab, Meteora launches of the last days). New buys are picked up within two minutes."];
    lines.push("", "You hear when the dev sells, bundlers or the first-second wallets dump, wallets tied to the dev leave, or the curve or pool loses its SOL. /guard off to stop.");
    return void d.send(chat, lines.join("\n"));
  };

  const tick = async (now = Date.now()): Promise<number> => {
    if (now - lastTick < TICK_EVERY_MS) return 0;
    lastTick = now;
    const all = Object.entries(await chats());
    if (!all.length) return 0;
    const byChat = new Map<number, Holding[]>();
    for (const [chat, wallet] of all) {
      const coins = await holdings(Number(chat), wallet, now);
      if (coins?.length) byChat.set(Number(chat), coins);
    }
    const mints = [...new Set([...byChat.values()].flat().map((c) => c.mint))];
    const states = new Map<string, GuardState>();
    for (let i = 0; i < mints.length; i += 20) {
      const r = await d.north<{ coins: GuardState[] }>(`/v1/chain/guard?mints=${mints.slice(i, i + 20).join(",")}`);
      for (const s of r?.coins ?? []) states.set(s.mint, s);
    }
    let sent = 0;
    for (const [chat, coins] of byChat) {
      for (const c of coins) {
        const s = states.get(c.mint);
        if (!s) continue;
        const key = `${chat}:${c.mint}`;
        const { memo, alerts } = guardStep(memos.get(key), s);
        memos.set(key, memo);
        if (!alerts.length) continue;
        sent += 1;
        await d.send(chat, guardMessage(s, alerts), [[{ text: "X-Ray it", callback_data: `xray:${s.mint}` }]]);
      }
    }
    if (sent) d.log(`[guard] ${sent} alerts`);
    return sent;
  };

  return { command, tick };
}
