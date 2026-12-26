import { gunzipSync } from "node:zlib";

/**
 * The saved tape's file format, kept apart so the node and the calibration scripts read it the same way.
 *
 * v1: plain JSON, each buyer an object with its field names.
 * v2: the same document, buyers and bundlers as short number lists (553 MB became 390 MB on 26 Dec). Not gzipped on
 * north: gzip took 40 s of CPU a save there; a gzipped file (one gzip member a piece) is still read.
 */

export interface SavedBuyer {
  sol: number;
  buys: number;
  tok?: number;
  sold?: number;
  out?: number;
  trades?: number;
  at?: number;
  exitAt?: number;
  peak?: number;
}

/** A time in ms written in seconds when it is whole seconds (block times are): the reader tells them apart by size. */
const time = (ms: number | undefined): number => (ms === undefined ? 0 : ms % 1000 === 0 ? ms / 1000 : ms);
const untime = (v: number | undefined): number | undefined => (!v ? undefined : v < 1e11 ? v * 1000 : v);

/**
 * [sol, buys, tok, sold, out, trades - buys, at, exitAt, peak], 0 for absent and trailing zeros cut.
 * peak is -1 when it equals tok, which it does for three buyers in four.
 */
export function encodeBuyer(b: SavedBuyer): number[] {
  const tok = b.tok ? Math.round(b.tok) : 0;
  const peak = b.peak ? Math.round(b.peak) : 0;
  const row = [
    Math.round(b.sol * 1e6) / 1e6,
    b.buys,
    tok,
    b.sold ? Math.round(b.sold) : 0,
    b.out ? Math.round(b.out * 1e6) / 1e6 : 0,
    b.trades !== undefined && b.trades !== b.buys ? b.trades - b.buys : 0,
    time(b.at),
    time(b.exitAt),
    peak && peak === tok ? -1 : peak,
  ];
  while (row.length > 2 && row[row.length - 1] === 0) row.pop();
  return row;
}

export function decodeBuyer(r: number[]): SavedBuyer {
  const [sol = 0, buys = 0, tok, sold, out, dt, at, exitAt, peak] = r;
  const b: SavedBuyer = { sol, buys };
  if (tok) b.tok = tok;
  if (sold) b.sold = sold;
  if (out) b.out = out;
  if (dt) b.trades = buys + dt;
  const a = untime(at);
  if (a !== undefined) b.at = a;
  const e = untime(exitAt);
  if (e !== undefined) b.exitAt = e;
  if (peak === -1) b.peak = tok;
  else if (peak) b.peak = peak;
  return b;
}

/** [tok, sold], sold -1 when the bundler sold all it took. */
export const encodeBundler = (b: { tok: number; sold: number }): number[] => [b.tok, b.sold === b.tok ? -1 : b.sold];
export const decodeBundler = (r: number[] | { tok: number; sold: number }): { tok: number; sold: number } =>
  Array.isArray(r) ? { tok: r[0] ?? 0, sold: r[1] === -1 ? (r[0] ?? 0) : (r[1] ?? 0) } : r;

/**
 * A saved tape read from its bytes, gzipped or not, one token at a time: the tokens array is cut at its top-level
 * objects without decoding the whole file into one string; what follows it (launchesBy, recent, prints...) is small.
 */
export function readTapeBuffer(raw: Buffer): Record<string, unknown> {
  const buf = raw[0] === 0x1f && raw[1] === 0x8b ? gunzipSync(raw) : raw;
  const lead = buf.toString("utf8", 0, 17);
  const m = /^\{"v":(\d),"tokens":\[$/.exec(lead);
  if (!m) return JSON.parse(buf.toString("utf8")) as Record<string, unknown>;
  const tokens: unknown[] = [];
  let depth = 0;
  let inStr = false;
  let esc = false;
  let start = -1;
  let end = -1;
  for (let i = lead.length; i < buf.length; i++) {
    const b = buf[i]!;
    if (inStr) {
      if (esc) esc = false;
      else if (b === 0x5c) esc = true;
      else if (b === 0x22) inStr = false;
      continue;
    }
    if (b === 0x22) inStr = true;
    else if (b === 0x7b || b === 0x5b) {
      if (depth === 0) start = i;
      depth++;
    } else if (b === 0x7d || b === 0x5d) {
      depth--;
      if (depth === 0) tokens.push(JSON.parse(buf.toString("utf8", start, i + 1)));
      else if (depth < 0) {
        end = i;
        break;
      }
    }
  }
  if (end < 0) throw new Error("tape: tokens array not closed");
  const rest = JSON.parse(`{"v":${m[1]}${buf.toString("utf8", end + 1)}`) as Record<string, unknown>;
  rest.tokens = tokens;
  return rest;
}

/**
 * Either version in the v1 shape (buyers [wallet, object], bundlers [wallet, {tok, sold}]), each wallet address one
 * string however many coins it sits in (1.74M mentions, 158k wallets on 26 Dec).
 */
export function decodeTape(saved: Record<string, unknown>): Record<string, unknown> {
  if (saved.v !== 1 && saved.v !== 2) return saved;
  const seen = new Map<string, string>();
  const one = (w: string): string => {
    const had = seen.get(w);
    if (had !== undefined) return had;
    seen.set(w, w);
    return w;
  };
  const v2 = saved.v === 2;
  for (const t of (saved.tokens ?? []) as Array<Record<string, unknown>>) {
    if (Array.isArray(t.buyers)) t.buyers = (t.buyers as unknown[][]).map((e) => (v2 ? [one(e[0] as string), decodeBuyer(e.slice(1) as number[])] : [one(e[0] as string), e[1]]));
    if (Array.isArray(t.bundlers)) t.bundlers = (t.bundlers as unknown[][]).map((e) => (v2 && e.length !== 2 ? [one(e[0] as string), decodeBundler(e.slice(1) as number[])] : [one(e[0] as string), decodeBundler(e[1] as { tok: number; sold: number })]));
    if (Array.isArray(t.launchBuys)) t.launchBuys = (t.launchBuys as unknown[][]).map((e) => [one(e[0] as string), e[1]]);
    if (typeof t.creator === "string") t.creator = one(t.creator);
  }
  saved.v = 1;
  return saved;
}
