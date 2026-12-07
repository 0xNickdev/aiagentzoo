import { useSyncExternalStore } from "react";

/** One trade as the node's chain stream sends it: cap in SOL after the trade, and what the tape knows of the wallet. */
export interface Trade {
  ts: number;
  buy: boolean;
  sol: number;
  cap: number;
  wallet: string;
  tags: Array<"dev" | "bundle" | "serial" | "ring">;
}
interface State {
  mint: string | null;
  /** The node streams this coin: the chart is live and the trades below are its. */
  on: boolean;
  /** USD per SOL, from the stream's first message. */
  rate: number | null;
  /** Newest first. */
  list: Trade[];
}

export const TRADES_SHOWN = 60;

/**
 * The trades tab's data. The chart already holds the coin's one live connection to the node; it hands the trades here
 * so the tab needs no second stream.
 */
let state: State = { mint: null, on: false, rate: null, list: [] };
const subs = new Set<() => void>();
const set = (s: State) => {
  state = s;
  for (const f of subs) f();
};

export const trades = {
  /** A new coin, or the stream closed: nothing shown until the node says what it has. */
  reset(mint: string | null) {
    set({ mint, on: false, rate: null, list: [] });
  },
  /** The stream's first message: the coin's last trades, and the stream is on. */
  first(mint: string, list: Trade[], rate: number | null) {
    set({ mint, on: true, rate, list: list.slice(0, TRADES_SHOWN) });
  },
  add(mint: string, list: Trade[]) {
    if (state.mint !== mint || !list.length) return;
    set({ ...state, list: [...list, ...state.list].slice(0, TRADES_SHOWN) });
  },
};

export function useTrades(mint: string): State {
  const s = useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => void subs.delete(f);
    },
    () => state,
  );
  return s.mint === mint ? s : { mint, on: false, rate: null, list: [] };
}
