/**
 * The pump.fun tape: every launch and trade on the bonding curve, read straight from Solana as it happens.
 *
 * A Yellowstone gRPC stream delivers every transaction that touches the pump.fun program or PumpSwap. Its logs
 * carry Anchor events (create, trade, complete; pool created, buy, sell); we decode the fields we need and keep a
 * rolling 48-hour picture per token: who launched it, how many bought and sold, whether the creator already dumped
 * their bag, and once it graduates, how its PumpSwap pool is doing.
 * Without a stream configured, nothing here runs and the agents fall back to the pump.fun HTTP API.
 */
import { curvePrice, TradeRing, type TradeRow } from "./radar-trades.ts";
import type { CurveNow, OddsInputs } from "./odds.ts";
import type { Unit } from "./price.ts";
import { type OperatorRecord, Operators } from "./operators.ts";
import { decodeTape, encodeBuyer, encodeBundler, readTapeBuffer } from "./tape-file.ts";
import { COMMON_WALLETS, type PrintRecord, type ToolPrint } from "./fingerprint.ts";
import { curveCapOf, CURVE_ALIVE_SOL, CURVE_DEAD_SOL, POOL_ALIVE_SOL, POOL_DEAD_SOL } from "../agents/judgement.ts";
import type { PumpEvent, Venue } from "./pumpParse.ts";
import { capsFrom, DAY_MS, devPattern, type DevPattern, hash32, type LaunchCode, launchCode, type LaunchOutcome, ordinal, repeatsOf, supplyOf, tempoOf, TIMELINE_MAX } from "./pumpHelpers.ts";

// The parser, the stream and the helpers live in their own modules; everything that imported them from here still can.
export { base58, fromBase58, parsePumpLogs, PUMP_AMM_PROGRAM, PUMP_PROGRAM, type PumpEvent, Reader, type Venue, WSOL } from "./pumpParse.ts";
export { capsFrom, devPattern, type DevPattern, type LaunchCode, launchCode, type LaunchOutcome, repeatsOf, tempoOf, TIMELINE_MAX } from "./pumpHelpers.ts";
export { startPumpStream, startRelayFeed, type StreamOptions, type StreamSink } from "./stream.ts";

/** Which chain a launchpad is on: the venue says it where an address's shape cannot (0x is BNB Chain and Base both). */
export const CHAIN_OF_VENUE: Record<Venue, "solana" | "bsc" | "base"> = { launchlab: "solana", dbc: "solana", raydium: "solana", cpmm: "solana", damm: "solana", dlmm: "solana", fourmeme: "bsc", flap: "bsc", clanker: "base" };
export const UNIT_OF_CHAIN: Record<"solana" | "bsc" | "base", Unit> = { solana: "SOL", bsc: "BNB", base: "ETH" };

/** A trade on a followed pool, as the buy bot reads it. */
export interface FollowedSwap {
  seq: number;
  mint: string;
  pool: string;
  isBuy: boolean;
  sol: number;
  tokens: number;
  user: string;
  ts: number;
  poolSol: number;
  tx: string | null;
}

/** The creator's cut where an event does not say it: pump.fun's curve takes 0.30%, PumpSwap's lowest tier 0.05%. */
const CURVE_CREATOR_FEE = 0.003;
const POOL_CREATOR_FEE = 0.0005;

/** What the chain says about a token, as of now. */
export interface ChainFacts {
  /**
   * Creator fees paid on this coin in SOL, from pump.fun's trade events: curve and PumpSwap pool. estimated: some
   * events were too old to carry the fee. partial: adopted, so only the trades read back or seen live.
   */
  creatorFees?: { total: number; curve: number; pool: number; estimated?: boolean; partial?: boolean };
  /** The odds model on this launch (see odds.ts): chance it runs past 85 SOL cap after minute five, chance the dev still dumps. */
  odds?: { run: number; devDumps: number | null; vsAverage: number } | null;
  /** Minutes since launch. */
  ageMin: number;
  /** Read from the chain on demand: launched before the stream watched. */
  adopted?: boolean;
  /** Adopted, and its dev is still being looked up. */
  creatorPending?: boolean;
  /** Adopted, and its trades before adoption could not be read back yet: the counts below start at adoption. */
  partial?: boolean;
  /** DexScreener's read of the pool, for an adopted coin whose trades could not be read back. */
  dex?: DexRead;
  /**
   * Adopted coins only: its launch as read back from the chain, oldest first. trades: launch trades read; minutes: how
   * far past the launch they reach; whole: the read met the latest trades, so nothing in between is missing. When not
   * whole, the first-second wallets' and bundlers' holdings and the churn are as they stood at that minute. null: the
   * launch was not read, so its first wallets, launch bundle and crew are not known (left out, not zero).
   */
  launch?: { trades: number; minutes: number; whole: boolean } | null;
  /** Launched in Mayhem Mode: pump.fun's bot trades it for its first 24 hours, so its volume and churn are partly that bot. */
  mayhem?: boolean;
  /** Launched on Raydium LaunchLab or Meteora's bonding curve; absent for pump.fun. */
  venue?: Venue;
  /** The platform on that launchpad, when known: StonkFun on LaunchLab. */
  platform?: string;
  /** The token it trades against when not SOL; then solIn, solOut and curveSol are not in SOL (curveSol stays null). */
  quote?: string | null;
  buys: number;
  sells: number;
  /** Distinct wallets that bought on the curve, counted up to 5,000 (then buyersMore is true). */
  buyers: number;
  /** True when there were more buyers than the tape counts. */
  buyersMore?: boolean;
  solIn: number;
  solOut: number;
  /** SOL sitting in the bonding curve right now. */
  curveSol: number | null;
  /** Share of the creator's own bought tokens they have sold, 0..1; null if the creator never bought. */
  creatorSold: number | null;
  /**
   * How the creator sold, when they sold anything: seconds from launch to the first sell and to the sell that took them
   * past half, SOL in and out (null on tokens first seen before it was counted), the share of their peak position
   * still held, whether they bought again after selling, and the cap at that main sell over the launch cap.
   */
  devSell?: { firstSec: number | null; mainSec: number | null; solIn: number | null; solOut: number | null; held: number | null; rebuy: boolean; capX: number | null };
  /** Tokens this creator launched in the last 24 hours, this one included. */
  creatorLaunches24h: number;
  graduated: boolean;
  /** Share of all SOL bought in that came from the five biggest buyers, 0..1: a few wallets propping it up. */
  top5Share: number | null;
  /** Buyers who came back and bought again (among the first 100): real interest leaves repeat buyers. */
  repeatBuyers: number;
  /** Trades in the first 15 minutes after launch. */
  trades15m: number;
  /** Wallets other than the creator that bought in the launch block or the next: a bundle. Null when the stream gave no slots. */
  bundleWallets: number | null;
  /** Share of the whole supply those wallets took, 0..1. */
  bundleShare: number | null;
  /** Of what the launch-block wallets bought, the share they still hold, 0..1; null without a launch bundle. */
  bundleKept?: number | null;
  /** Wallets that bought it in blocks of four or more buyers, at any point of its life; what they hold now and held at most, of the supply. */
  bundlers?: number;
  bundlersHeld?: number;
  bundlersPeak?: number;
  bundledSol?: number | null;
  /** Set when the token is older than the bundle reader: bundles are counted from this time only. */
  bundlesSince?: number | null;
  /** After graduation, on PumpSwap: SOL in the pool now, null before it has one. */
  poolSol: number | null;
  ammBuys: number;
  ammSells: number;
  ammSolIn: number;
  ammSolOut: number;
  /** Wallets other than the creator that bought in the first 5 seconds: snipers and the bundle together. */
  earlyWallets?: number;
  /** Share of the supply those wallets bought, 0..1. */
  earlyShare?: number;
  /** Share of the supply they still hold from the curve and pool trades the tape saw, 0..1 (tokens moved out by transfer still count). */
  earlyHeld?: number;
  /** Share of curve volume (SOL in and out) from wallets that bought and sold it back, three trades or more: churn, not holders. 0..1, a floor. */
  washShare?: number;
  /** Times a wallet bought and sold in the same transaction: a bump bot keeping the token on the front page. */
  bumps?: number;
  /** Early wallets that also bought in the first seconds of two or more of this creator's other launches: the creator's own crew. */
  creatorCrew?: number;
  /** Early wallets that sniped three or more other launches together with another early wallet here: a ring. */
  ringWallets?: number;
  /** Early wallets that sniped ten or more launches in two days: professional snipers waiting to sell. */
  serialSnipers?: number;
  /** Share of the supply the creator's crew and ring wallets still hold, 0..1, from the trades the tape saw. */
  crewHeld?: number;
  /** Its pool fell to a fifth of its best after graduation: the liquidity left. */
  drained?: boolean;
}

const capsOf = (t: Tracked, unit: Unit) => capsFrom(t, unit);

/** How long after a dump the price is still watched: what buyers who stayed went through. */
const AFTER_DUMP_MS = 30 * 60_000;
/** A buy this many slots after the create still counts as part of the launch bundle. */
const BUNDLE_SLOTS = 1;
/** Four or more wallets buying in one block is a bundle, whenever it happens. */
const BUNDLE_MIN = 4;
/** ...and together take at least half a percent of the supply in that block. */
const BUNDLE_MIN_SHARE = 0.005;
const BUNDLERS_MAX = 3_000;

type Crew = { creatorCrew: number; ringWallets: number; serialSnipers: number };
type CrewMembers = { crew: Set<string>; ring: Set<string>; serial: Set<string> };

/** One of a token's first 100 buyers, as the tape saw them trade it. */
interface Buyer {
  sol: number;
  buys: number;
  /** Tokens bought, tokens sold back, SOL taken out, trades in all, and when they first bought (ms). Older snapshots lack them. */
  tok?: number;
  sold?: number;
  out?: number;
  trades?: number;
  at?: number;
  /** When they had sold back nine tenths of what they bought. */
  exitAt?: number;
  /** The most they held at once. A bot that buys and sells it back over and over buys more than the supply in all; this is what it actually took. */
  peak?: number;
}

/**
 * Whether a coin's trade amounts are SOL. A pump.fun curve paired with another token reports that token's amounts;
 * Meteora's and LaunchLab's curves and every pool are read in SOL at the quote's price, whatever they trade against.
 */
const inSol = (t: Pick<Tracked, "quote" | "venue">) => !t.quote || Boolean(t.venue);
const notePeak = (b: Buyer) => {
  const pos = (b.tok ?? 0) - (b.sold ?? 0);
  if (pos > (b.peak ?? 0)) b.peak = pos;
};
/** How the creator sold, read from their own trades on the tape. */
const devSellOf = (t: Tracked): NonNullable<ChainFacts["devSell"]> => {
  const sec = (at: number | null | undefined) => (at === null || at === undefined ? null : Math.max(0, Math.round((at - t.createdAt) / 1000)));
  // Everything they bought is the peak they could hold: a rebuy is counted in it, so the share held reads against it.
  const peak = t.devBought;
  const held = Math.max(0, t.devBought - t.devSold);
  const r3 = (n: number) => Math.round(n * 1000) / 1000;
  return {
    firstSec: sec(t.devFirstSellAt),
    mainSec: sec(t.dumpedAt),
    solIn: t.devIn === undefined ? null : r3(t.devIn),
    solOut: t.devOut === undefined ? null : r3(t.devOut),
    held: peak > 0 ? r3(Math.min(1, held / peak)) : null,
    rebuy: t.devRebuy === true,
    capX: t.capDump !== undefined && t.capFirst ? Math.round((t.capDump / t.capFirst) * 100) / 100 : null,
  };
};
/** What a first buyer took: the most they held at once (older snapshots only have the total bought). */
const tookOf = (b: Buyer, supply: number) => Math.min(b.peak ?? b.tok ?? 0, supply);

/** A pool as DexScreener reads it. */
export interface DexRead {
  priceUsd: number | null;
  mcapUsd: number | null;
  liquidityUsd: number | null;
  poolSol: number | null;
  buys24h: number | null;
  sells24h: number | null;
  at: number;
}

interface Tracked {
  mint: string;
  /** A radar candidate's trades from minute five to twenty (radar-trades.ts); set only for candidates. */
  ring?: TradeRing;
  /** The token it trades against when not SOL; its amounts below are then in that token, not SOL. */
  quote?: string | null;
  /** Launched in Mayhem Mode: two billion supply, and pump.fun's bot trades it for a day. */
  mayhem?: boolean;
  /** Launched on Raydium LaunchLab or Meteora's bonding curve instead of pump.fun. */
  venue?: Venue;
  platform?: string;
  /** The whole supply, when it is not pump.fun's billion. */
  supply?: number;
  /** The Raydium AMM v4 or CPMM pool a launch straight into Raydium opened; never one of the PumpSwap pools. */
  rayPool?: string;
  /** When the pool's SOL was last read from a Raydium or Meteora pool trade, so a read-back never winds it back. */
  poolSolAt?: number;
  /**
   * A LaunchLab or Meteora coin's pool after graduation (Raydium AMM v4 or CPMM, or DAMM v2) and its program: the
   * migration's pool, its trades counted as this coin's, followed like a Raydium launch's pool.
   */
  gradPool?: string;
  gradVenue?: Venue;
  /** Where its metadata lives. */
  uri?: string;
  /** Launched before the stream watched: read from the chain on demand, live from adoptedAt on. Never marked or graded. */
  adopted?: boolean;
  adoptedAt?: number;
  /** When the trade that set curveSol happened (its ts): an older trade never moves it. */
  curveAt?: number;
  /** Adopted, and who launched it is still being looked up: no dev facts until then. */
  creatorPending?: boolean;
  /** Where an adopted coin was found trading, so a read-back can be tried again after a restart. */
  adoptFrom?: { kind: "raydium" | "pumpswap" | "curve"; pool: string };
  /** Whether the read-back of its past trades worked, and how many it read. */
  backfillOk?: boolean;
  tradesRead?: number;
  /** The oldest trade a read-back applied (ms): an adopted coin's numbers start there unless its launch was read. */
  readFrom?: number;
  /**
   * An adopted coin whose launch was read back from the chain, oldest first: trades read, the last one's time, whether
   * the read met the latest trades. When it did not, `at` keeps what the first-second wallets and the bundlers held and
   * the churn as of that last trade: the trades in the gap after it are not read, so later numbers would be guesses.
   */
  launchRead?: { trades: number; to: number; whole: boolean; at?: { earlyHeld: number; washShare: number; held: Record<string, number>; bundlers: number; bundleHeld: number; bundlePeak: number; bundledSol: number } };
  dex?: DexRead;
  /** When the mint itself was made, when that is well before its pool opened (createdAt is the pool's opening then). */
  mintCreatedAt?: number;
  /** The keys of its launch transaction's tool print: the exact build and its shape. */
  print?: string;
  shape?: string;
  name: string;
  symbol: string;
  creator: string;
  createdAt: number;
  buys: number;
  sells: number;
  buyers: Map<string, Buyer>;
  /** Buyers past the first 100, kept only as 32-bit hashes so a busy token still gets a true count. */
  moreBuyers?: Set<number>;
  trades15m: number;
  solIn: number;
  solOut: number;
  curveSol: number | null;
  devBought: number;
  devSold: number;
  /** SOL the creator put in and took out, curve and pool; absent on tokens first seen before it was counted. */
  devIn?: number;
  devOut?: number;
  /** Wallets other than the creator still holding when the creator dumped: the people left with the bag. */
  heldAtDump?: number;
  /** When the creator first sold anything. */
  devFirstSellAt?: number;
  /** The creator bought again after they had sold. */
  devRebuy?: boolean;
  /**
   * Market cap in SOL, from each trade's price: the most in the first second, the peak and when, at the creator's
   * dump, and the lowest and highest in the 30 minutes after it. Absent on tokens first seen before caps were kept.
   */
  capFirst?: number;
  capPeak?: number;
  capPeakAt?: number;
  capDump?: number;
  capLow?: number;
  capHigh?: number;
  /** The cap the last trade's price put on it, in SOL. */
  capNow?: number;
  /**
   * Minute candles of the cap in SOL from every trade the tape applied, flat: [minute (s), open, high, low, close,
   * SOL traded] per bar, oldest first, at most BARS_MAX. What the x-ray's chart draws, live.
   */
  bars?: number[];
  /** When the live feed first showed it and the cap it had then, in SOL: the reference a reader keeps. */
  feedAt?: number;
  feedCap?: number;
  graduated: boolean;
  /** The creator has sold half of what they bought; announced once. */
  dumped: boolean;
  /** When that happened. */
  dumpedAt: number | null;
  /** The slot the token was created in, when the stream says. */
  createSlot: number | null;
  /** Tokens each non-creator wallet bought in the launch block or the next. */
  launchBuys: Map<string, number>;
  /** Its PumpSwap pool, once graduated. */
  pool: string | null;
  poolSol: number | null;
  /** The most SOL its pool has held; a pool that falls far below it was drained. */
  poolPeak: number | null;
  drained: boolean;
  ammBuys: number;
  ammSells: number;
  ammSolIn: number;
  ammSolOut: number;
  /** Same-transaction buy and sell by one wallet, counted. */
  bumps?: number;
  /** The last curve trade, to spot a buy and a sell in one transaction. Not saved. */
  last?: { tx: string; user: string; isBuy: boolean };
  /** The early and churn numbers as they stood five minutes in, for the check's own record. */
  at5?: { earlyHeld: number; earlyWallets: number; washShare: number; bumps: number; creatorCrew?: number; ringWallets?: number; at?: number; curve?: number | null; trades?: number; vol?: number };
  /** Crew and ring counts, worked out at most once a minute. Not saved. */
  crew?: { at: number; counts: Crew; members: CrewMembers };
  /**
   * The last priced trades, [ts, sol, cap in SOL, wallet, 1 buy / 0 sell], oldest first: the x-ray's trades tab. Kept
   * only while the coin trades: dropped after TRADES_IDLE_MS without one. Not saved.
   */
  tape?: LiveTrade[];
  /**
   * The last day's trades of an older coin someone x-rayed, [ts, sol, wallet, 1 buy / 0 sell], oldest first, from
   * `recentFrom` on (or its adoption, so its read-back lands here too): the volume-farm read. Not saved.
   */
  recent?: Array<[number, number, string, 0 | 1]>;
  recentFrom?: number;
  /**
   * Bundlers: wallets that bought it in a block where four or more wallets bought at once, at any point of its life,
   * on the curve or in the pool. What each bought and sold since, the SOL they put in, and the most they held together.
   */
  bundlers?: Map<string, { tok: number; sold: number }>;
  /** A pinned coin's newest transaction seen, so a restart can read what it missed from there. */
  lastTx?: string;
  bundledSol?: number;
  bundleHeld?: number;
  bundlePeak?: number;
  /** Which timed readings were taken of it: 1 for five minutes in, 2 for twenty, 4/8/16 for one, two, three. */
  marked?: number;
  /** The largest single curve buy, and how many curve buys were under TINY_BUY_SOL: the shape the timed readings keep. */
  maxBuy?: number;
  tinyBuys?: number;
  /** Creator fees its trades paid, in SOL: on the curve and in the PumpSwap pool, from pump.fun's events. */
  cfCurve?: number;
  cfPool?: number;
  /** Some of it estimated from volume: events too old to carry the fee. */
  cfEst?: boolean;
  /** The block being read and who bought in it. Not saved. */
  bslot?: number;
  bpend?: Map<string, { tok: number; sol: number }>;
}

/** What the tape knows about one creator wallet over the last two days. */
export interface CreatorRecord {
  wallet: string;
  launches24h: number;
  launches48h: number;
  /** Of those, how many the creator sold half or more of their own bag in. */
  dumped: number;
  /** Median minutes from launch to that sale. */
  medianDumpMin: number | null;
  graduated: number;
  recent: LaunchOutcome[];
  /** What this dev's launches usually do, from as many as are known; null with too few to say. */
  pattern?: DevPattern | null;
  /** Tickers launched more than once: a dev relaunching PAW again and again. */
  repeats?: Array<{ symbol: string; n: number }>;
  /** Launches a day while active, and days since the last one. */
  tempo?: { perDay: number; idleDays: number };
  /** Every launch counted above, oldest first, one code each ("d" dumped, "g" graduated, "a" not dumped, "u" too young); at most the last 1000. */
  timeline?: LaunchCode[];
}

/** A fresh token that passed the basic checks the tape can make; not a judgement of its worth. */
export interface CleanLaunch {
  mint: string;
  symbol: string;
  name: string;
  ageMin: number;
  buyers: number;
  buyersMore?: boolean;
  repeatBuyers: number;
  top5Share: number | null;
  creatorSold: number | null;
  curveSol: number | null;
  graduated: boolean;
}

/** A moment on the tape worth showing as it happens: the live map flashes on these. */
export interface PulseEvent {
  seq: number;
  at: number;
  kind: "launch" | "serial" | "dump" | "graduated" | "whale" | "drained";
  mint: string;
  symbol: string;
  text: string;
  /** The Solana transaction that shows it: the creator's sell, the big buy, the launch. Check it on any explorer. */
  tx?: string;
  /** Who launched the token. */
  creator?: string;
}

const PULSE_KEEP = 300;
/** Loud moments are kept two days, so a post that names one can still be checked. */
const MOMENTS_KEEP_MS = 48 * 3_600_000;
const MOMENTS_MAX = 50_000;

/** A pool that held at least this much SOL and fell below this share of it was drained. */
const DRAIN_MIN_PEAK = 20;
const DRAIN_SHARE = 0.2;
/** A drained pool back to this share of its best is live again. */
const DRAIN_RECOVERED = 0.5;
/** A single buy this big stands out on a fresh pump.fun token. */
const WHALE_SOL = 10;
/** The timed readings: minutes in, and the bit each sets in `marked`. */
export type MarkMin = 1 | 2 | 3 | 5 | 20;
const MARK_BITS: ReadonlyArray<readonly [MarkMin, number]> = [[1, 4], [2, 8], [3, 16], [5, 1], [20, 2]];
/** Real SOL in a pump.fun curve near its end (it completes at about 85): a pool opened past it is the migration. */
const GRAD_CURVE_SOL = 80;
/** A curve buy under this is dust: bots and volume makers, counted for the timed readings. */
const TINY_BUY_SOL = 0.05;

const KEEP_MS = 48 * 3_600_000;
/**
 * Newest launches kept in order: six hours and more even at a busy 50 a minute. It was 500 (about 20 minutes),
 * which left the clean list looking at nothing older than that.
 */
const RECENT_KEEP = 20_000;
/**
 * A ceiling for the tape, well above two days of launches (about 100,000). It was 30,000, under what two days hold, so
 * every launch ran a full prune over the whole tape that removed nothing: north fell minutes behind the chain.
 */
const MAX_TRACKED = 250_000;
/** A coin's last trades kept for the x-ray's trades tab, and how long a quiet coin keeps them. */
export const TRADES_KEEP = 40;
export const TRADES_IDLE_MS = 30 * 60_000;
/** The volume-farm window: a day of trades, at most `FARM_KEEP`, on at most `FARM_COINS` coins at once. */
export const FARM_MS = 24 * 3_600_000;
export const FARM_KEEP = 3_000;
export const FARM_COINS = 1_500;
/** A volume farm: wallets that bought and sold back about as much (within 2x), four trades or more, did half the SOL traded. */
export const FARM = { minTrades: 60, minSol: 5, roundTripShare: 0.5, walletTrades: 4 } as const;
export interface RecentVolume {
  /** First and last trade of the window read, ms. */
  from: number;
  to: number;
  trades: number;
  wallets: number;
  sol: number;
  /** Wallets that bought and sold back about as much, and their share of the SOL traded. */
  roundTripWallets: number;
  roundTripShare: number;
  /** The five busiest wallets' share of the SOL traded. */
  top5Share: number;
  farm: boolean;
}
type LiveTrade = [ts: number, sol: number, cap: number, wallet: string, buy: 0 | 1];
/** A trade as the x-ray shows it: who, which way, how much, at what cap, and what the tape knows of the wallet. */
export interface TradeView {
  ts: number;
  buy: boolean;
  sol: number;
  /** Market cap after the trade, in SOL. */
  cap: number;
  wallet: string;
  /** dev: the creator; bundle: bought in the launch block; serial: snipes launches to sell them; ring: buys with the same wallets launch after launch. */
  tags: Array<"dev" | "bundle" | "serial" | "ring">;
}
export type LivePoint = { ts: number; cap: number; sol: number; trade: TradeView };
/** The first buyers are kept whole (amounts, repeat buys); past that only a hash, to count them. */
const BUYERS_FULL = 100;
const BUYERS_MAX = 5_000;
/** A buy this soon after the create is a sniper's or the creator's friends': nobody else could have seen it yet. */
const EARLY_MS = 5_000;
/** The latest trade that may stand for the five-minute reading of a token. */
const AT5_LATEST = 10 * 60_000;
/** First-second buys remembered per wallet. */
const EARLY_KEEP = 300;
/** Sniping this many launches together makes two wallets a ring. */
const RING_TOGETHER = 3;
/** Sniping this many launches in two days makes a wallet a serial sniper. */
const SERIAL_SNIPES = 10;

/** How long a creator's two-day record is kept between asks (creator()). */
const CREATOR_KEEP_MS = 5_000;

export class PumpTape {
  private readonly tokens = new Map<string, Tracked>();
  /** The coins feedCandidates looks at for the soon and migrated boards, walked every ten seconds. */
  private boardPool: { at: number; mints: string[] } | null = null;
  /** Launches each wallet bought in the first seconds of, oldest first: rebuilt from the tokens on load, never saved. */
  private readonly earlyBy = new Map<string, string[]>();
  private earlyPrunedAt = 0;
  /** When this tape began reading bundles; a token launched before it has only part of its life counted. */
  bundleSince = Date.now();
  /** Since when the feed stamps a coin with the cap it first showed at; older coins were on the board unstamped. */
  feedSince = Date.now();
  private prunedAt = 0;
  private readonly launchesBy = new Map<string, number[]>();
  /** Newest launches first, mints only. */
  private recent: string[] = [];
  connected = false;
  lastEventAt = 0;
  seen: { launches: number; trades: number; launchlab?: number; dbc?: number; raydium?: number; cpmm?: number; damm?: number; dlmm?: number; fourmeme?: number; flap?: number; clanker?: number } = { launches: 0, trades: 0 };
  /** What the amounts are in: SOL on Solana, BNB on BNB Chain, ETH on Base. The moments' wording and the dollar caps read it. */
  readonly unit: Unit;

  constructor(unit: Unit = "SOL") {
    this.unit = unit;
  }
  private pulse: PulseEvent[] = [];
  private pulseSeq = 0;
  /** Pools followed whether or not the tape tracks the token: the zoo's own, for the buy bot. */
  private readonly followed = new Map<string, { mint: string; swaps: FollowedSwap[]; txs: Set<string> }>();
  private followSeq = 0;
  /** Mints each creator launched, newest last, for as long as the tokens are kept. */
  private readonly byCreator = new Map<string, string[]>();
  /** Launches by tool print, oldest first, and what each print is. */
  private readonly byPrint = new Map<string, string[]>();
  /** Wallets that signed one transaction together, read from its signatures; Solana only. */
  readonly operators = new Operators();
  private readonly prints = new Map<string, ToolPrint>();
  /** PumpSwap pools of the tokens on the tape, pool to mint. */
  private readonly pools = new Map<string, string>();
  /**
   * Mints kept past the two-day window for as long as the node runs: the zoo's own coin, read whole from the chain
   * once and from then on by the stream like any fresh launch. Kept out of the creator, print and sniper lists, which
   * count the last two days only.
   */
  private readonly pinned = new Set<string>();
  /** Every loud moment (not plain launches) of the last two days, oldest first. */
  private moments: PulseEvent[] = [];
  /** Per-second counts over the last minute, a ring indexed by second. */
  private readonly seconds = Array.from({ length: 60 }, () => ({ sec: -1, launches: 0, trades: 0 }));

  /** Called on a launch straight into a Raydium pool, whose name, symbol and supply are read from the chain afterwards. */
  onPoolLaunch?: (mint: string) => void;

  /** Called when a Raydium launch's name or symbol arrives after its launch moment went out with "?". */
  onMetaFilled?: (mint: string, symbol: string) => void;

  /** What the chain said of a Raydium launch after the fact: a name and symbol where it had none, its real supply. */
  fillMeta(mint: string, meta: { name?: string; symbol?: string; supply?: number; mintCreatedAt?: number }): boolean {
    const t = this.tokens.get(mint);
    if (!t) return false;
    if (meta.name && !t.name) t.name = meta.name;
    const gotSymbol = Boolean(meta.symbol && !t.symbol);
    if (meta.symbol && !t.symbol) t.symbol = meta.symbol;
    if (meta.supply && meta.supply > 0) t.supply = meta.supply;
    // Older than its pool by more than a minute: the coin was made first and the pool opened on it later.
    if (meta.mintCreatedAt && meta.mintCreatedAt < t.createdAt - 60_000) t.mintCreatedAt = meta.mintCreatedAt;
    if (gotSymbol) {
      // The launch moment already went out with "?": it takes the symbol, so the feed and the record do not keep the "?".
      const symbol = t.symbol.replace(/\s+/g, " ").trim().slice(0, 16) || "?";
      for (const list of [this.pulse, this.moments]) for (const e of list) if (e.mint === mint && e.symbol === "?") e.symbol = symbol;
      this.onMetaFilled?.(mint, symbol);
    }
    return true;
  }

  /** Set by the stream: follow this Raydium pool's trades from now on. */
  followRaydium?: (pool: string, now: number, venue?: Venue) => void;

  /** While set, trades are applied without moments or the live counters: a backfill of the past is not news. */
  private quiet = false;

  /** Pages watching a coin's price live (the x-ray chart): told of every priced trade as it is applied. */
  private readonly liveWatch = new Map<string, Set<(p: LivePoint) => void>>();
  /** Coins holding a trades tape, so the quiet ones can let theirs go. */
  private readonly taped = new Set<string>();
  private tapeSweptAt = 0;

  /** Follows a coin's priced trades as they land; returns the unsubscribe. */
  watchLive(mint: string, fn: (p: LivePoint) => void): () => void {
    let set = this.liveWatch.get(mint);
    if (!set) this.liveWatch.set(mint, (set = new Set()));
    set.add(fn);
    return () => {
      set!.delete(fn);
      if (!set!.size) this.liveWatch.delete(mint);
    };
  }

  /** Keeps a trade on the coin's tape; a read-back can land older trades late, so the tape is kept in time order. */
  private noteTrade(t: Tracked, tr: LiveTrade): void {
    if (t.recentFrom !== undefined) {
      const r = (t.recent ??= []);
      const prev = r[r.length - 1];
      r.push([tr[0], tr[1], tr[3], tr[4]]);
      if (prev && prev[0] > tr[0]) r.sort((a, b) => a[0] - b[0]);
      const end = r[r.length - 1]![0];
      let cut = 0;
      while (cut < r.length && end - r[cut]![0] > FARM_MS) cut++;
      if (r.length - cut > FARM_KEEP) cut = r.length - FARM_KEEP;
      if (cut) r.splice(0, cut);
    }
    const tape = (t.tape ??= []);
    const last = tape[tape.length - 1];
    tape.push(tr);
    if (last && last[0] > tr[0]) tape.sort((a, b) => a[0] - b[0]);
    if (tape.length > TRADES_KEEP) tape.splice(0, tape.length - TRADES_KEEP);
    this.taped.add(t.mint);
    const now = Date.now();
    if (now - this.tapeSweptAt > 60_000) {
      this.tapeSweptAt = now;
      for (const m of this.taped) {
        const x = this.tokens.get(m);
        const end = x?.tape?.[x.tape.length - 1];
        if (x && end && now - end[0] < TRADES_IDLE_MS) continue;
        if (x) x.tape = undefined;
        this.taped.delete(m);
      }
    }
  }

  private viewOf(t: Tracked, [ts, sol, cap, wallet, buy]: LiveTrade): TradeView {
    const tags: TradeView["tags"] = [];
    if (wallet === t.creator) tags.push("dev");
    if (t.launchBuys.has(wallet)) tags.push("bundle");
    // The crew read is the one worked out at most once a minute; not read again for a trade.
    if (t.crew?.members.serial.has(wallet)) tags.push("serial");
    if (t.crew?.members.ring.has(wallet)) tags.push("ring");
    return { ts, buy: buy === 1, sol, cap, wallet, tags };
  }

  /** Coins keeping a day of trades for the volume-farm read, oldest watch first. */
  private readonly recentWatched = new Set<string>();

  /** Starts keeping a day of this coin's trades (seeded with the trades tab's last ones); the oldest watch makes room. */
  watchRecent(mint: string, now = Date.now()): void {
    const t = this.tokens.get(mint);
    if (!t || t.recentFrom !== undefined) return;
    t.recentFrom = now;
    t.recent = (t.tape ?? []).map((x) => [x[0], x[1], x[3], x[4]] as [number, number, string, 0 | 1]);
    this.recentWatched.add(mint);
    this.trimRecent();
  }

  private trimRecent(): void {
    while (this.recentWatched.size > FARM_COINS) {
      const old = this.recentWatched.values().next().value as string;
      this.recentWatched.delete(old);
      const o = this.tokens.get(old);
      if (o) o.recent = o.recentFrom = undefined;
    }
  }

  /**
   * The last day's trading of a watched coin: how much of it is wallets that buy and sell back about as much, and how
   * much the five busiest did. Null under 60 trades or 5 SOL: too little to say.
   */
  recentVolumeOf(mint: string, now = Date.now()): RecentVolume | null {
    const r = this.tokens.get(mint)?.recent;
    if (!r?.length) return null;
    const by = new Map<string, { buy: number; sell: number; n: number }>();
    let sol = 0;
    let trades = 0;
    let from = Infinity;
    let to = 0;
    for (const [ts, x, w, buy] of r) {
      if (now - ts > FARM_MS) continue;
      const e = by.get(w) ?? { buy: 0, sell: 0, n: 0 };
      if (buy) e.buy += x;
      else e.sell += x;
      e.n++;
      by.set(w, e);
      sol += x;
      trades++;
      from = Math.min(from, ts);
      to = Math.max(to, ts);
    }
    if (trades < FARM.minTrades || sol < FARM.minSol) return null;
    let rt = 0;
    let rtSol = 0;
    for (const e of by.values()) {
      if (e.n < FARM.walletTrades || !e.buy || !e.sell || Math.min(e.buy, e.sell) * 2 < Math.max(e.buy, e.sell)) continue;
      rt++;
      rtSol += e.buy + e.sell;
    }
    const top5 = [...by.values()].map((e) => e.buy + e.sell).sort((a, b) => b - a).slice(0, 5).reduce((a, b) => a + b, 0);
    const r3 = (n: number) => Math.round(n * 1000) / 1000;
    const roundTripShare = r3(rtSol / sol);
    return { from, to, trades, wallets: by.size, sol: Math.round(sol * 10) / 10, roundTripWallets: rt, roundTripShare, top5Share: r3(top5 / sol), farm: roundTripShare >= FARM.roundTripShare };
  }

  /** A coin's last trades, newest first, with what the tape knows of each wallet; null when the tape does not hold the coin. */
  tradesOf(mint: string, now = Date.now()): TradeView[] | null {
    const t = this.tokens.get(mint);
    if (!t) return null;
    const tape = t.tape && now - t.tape[t.tape.length - 1]![0] < TRADES_IDLE_MS ? t.tape : [];
    return tape.map((x) => this.viewOf(t, x)).reverse();
  }

  /** How many pages watch prices live, for the status line. */
  liveWatchers(): number {
    let n = 0;
    for (const s of this.liveWatch.values()) n += s.size;
    return n;
  }

  /**
   * Coins whose ticker matches, from the tape (two days): an exact ticker first, then ones starting with it, busiest
   * first. For the x-ray's search box.
   */
  searchSymbol(q: string, limit = 8): Array<{ mint: string; symbol: string; name: string; createdAt: number; capSol: number | null; venue: string | null; buyers: number }> {
    const k = q.replace(/^\$/, "").trim().toLowerCase();
    if (!k) return [];
    const hits: Array<{ t: Tracked; exact: boolean }> = [];
    for (const t of this.tokens.values()) {
      if (!inSol(t)) continue;
      const s = (t.symbol ?? "").toLowerCase();
      if (s === k) hits.push({ t, exact: true });
      else if (s.startsWith(k) || (k.length >= 3 && (t.name ?? "").toLowerCase().includes(k))) hits.push({ t, exact: false });
    }
    const size = (t: Tracked) => t.buyers.size + (t.moreBuyers?.size ?? 0);
    hits.sort((a, b) => Number(b.exact) - Number(a.exact) || size(b.t) - size(a.t) || b.t.createdAt - a.t.createdAt);
    return hits.slice(0, limit).map(({ t }) => ({ mint: t.mint, symbol: t.symbol, name: t.name, createdAt: t.createdAt, capSol: t.capNow ?? null, venue: t.venue ?? null, buyers: size(t) }));
  }

  /** A coin's minute candles of the cap in SOL, oldest first: [minute (s), open, high, low, close, SOL traded]. */
  barsOf(mint: string): Array<[number, number, number, number, number, number]> | null {
    const t = this.tokens.get(mint);
    if (!t || !inSol(t)) return null;
    const b = t.bars ?? [];
    const out: Array<[number, number, number, number, number, number]> = [];
    for (let i = 0; i < b.length; i += 6) out.push([b[i]!, b[i + 1]!, b[i + 2]!, b[i + 3]!, b[i + 4]!, b[i + 5]!]);
    return out;
  }

  /**
   * A coin launched before the stream watched, read from the chain on demand: it goes on the tape from now, its pool is
   * followed, and the recent trades read back from the chain are applied quietly, oldest first. Not in the feed, the
   * launches list, the timed readings or the odds: none of those can judge a coin whose launch nobody here saw.
   */
  adoptToken(a: { mint: string; creatorPending?: boolean; kind?: "raydium" | "pumpswap" | "curve"; venue?: Venue; poolVenue?: Venue; quote?: string; platform?: string; mayhem?: boolean; pool: string; creator: string; createdAt: number; createSlot?: number | null; mintCreatedAt?: number | null; name?: string; symbol?: string; supply?: number; trades?: Array<{ ev: PumpEvent; tx?: string; slot?: number }> }, now = Date.now()): boolean {
    if (this.tokens.has(a.mint)) return false;
    this.tokens.set(a.mint, {
      mint: a.mint,
      quote: a.quote ?? null,
      ...(a.venue ? { venue: a.venue } : {}),
      ...(a.platform ? { platform: a.platform } : {}),
      ...(a.mayhem ? { mayhem: true } : {}),
      adoptFrom: { kind: a.kind ?? "raydium", pool: a.pool },
      ...(a.creatorPending ? { creatorPending: true } : {}),
      ...(a.supply ? { supply: a.supply } : {}),
      // A launchpad coin found in the pool it graduated to: that pool is its graduation's, not a launch's.
      ...((a.kind ?? "raydium") === "raydium" ? (a.poolVenue ? { gradPool: a.pool, gradVenue: a.poolVenue } : { rayPool: a.pool }) : {}),
      adopted: true,
      adoptedAt: now,
      // Adopted coins are older ones: the day of trades read back lands in the volume-farm window too.
      recentFrom: now,
      recent: [],
      ...(a.mintCreatedAt && a.mintCreatedAt < a.createdAt - 60_000 ? { mintCreatedAt: a.mintCreatedAt } : {}),
      name: a.name ?? "",
      symbol: a.symbol ?? "",
      creator: a.creator,
      createdAt: a.createdAt,
      buys: 0,
      sells: 0,
      buyers: new Map(),
      trades15m: 0,
      solIn: 0,
      solOut: 0,
      curveSol: null,
      devBought: 0,
      devSold: 0,
      devIn: 0,
      devOut: 0,
      capPeak: 0,
      graduated: Boolean(a.poolVenue),
      dumped: false,
      dumpedAt: null,
      // Known when its launch was read back: the launch block's buyers are then its bundle, as for a launch the stream saw.
      createSlot: a.createSlot ?? null,
      launchBuys: new Map(),
      pool: null,
      poolSol: null,
      poolPeak: null,
      drained: false,
      ammBuys: 0,
      ammSells: 0,
      ammSolIn: 0,
      ammSolOut: 0,
    });
    this.recentWatched.add(a.mint);
    this.trimRecent();
    if (a.creator) {
      const mine = this.byCreator.get(a.creator) ?? [];
      mine.push(a.mint);
      this.byCreator.set(a.creator, mine);
    }
    const kind = a.kind ?? "raydium";
    // Followed where it trades: a Raydium pool by the stream's Raydium lane, a PumpSwap pool by the pools lane. A curve
    // needs nothing: the stream reads every pump.fun, LaunchLab and Meteora curve trade already.
    if (kind === "raydium") this.followRaydium?.(a.pool, now, a.poolVenue ?? a.venue);
    if (kind === "pumpswap") {
      const t = this.tokens.get(a.mint)!;
      t.graduated = true;
      t.pool = a.pool;
      this.pools.set(a.pool, a.mint);
    }
    if (a.trades?.length) this.backfill(a.mint, a.trades, now);
    return true;
  }

  /**
   * The opening of an adopted coin, found after its card went up: its creator and launch time, and what the trades
   * already read say about the creator. No moments: this is the past.
   */
  fillOpening(mint: string, o: { creator?: string; createdAt?: number; name?: string; symbol?: string; quote?: string; platform?: string; supply?: number; mintCreatedAt?: number }): boolean {
    const t = this.tokens.get(mint);
    if (!t || !t.adopted) return false;
    t.creatorPending = undefined;
    if (o.name && !t.name) t.name = o.name;
    if (o.symbol && !t.symbol) t.symbol = o.symbol;
    if (o.quote && !t.quote) t.quote = o.quote;
    if (o.platform && !t.platform) t.platform = o.platform;
    if (o.supply && !t.supply) t.supply = o.supply;
    if (o.createdAt) t.createdAt = o.createdAt;
    if (o.mintCreatedAt && o.mintCreatedAt < t.createdAt - 60_000) t.mintCreatedAt = o.mintCreatedAt;
    if (o.creator && !t.creator) {
      t.creator = o.creator;
      const mine = this.byCreator.get(o.creator) ?? [];
      mine.push(mint);
      this.byCreator.set(o.creator, mine);
      // Trades read before the creator was known: theirs become the dev's.
      const b = t.buyers.get(o.creator);
      if (b) {
        t.devBought = b.tok ?? 0;
        t.devSold = b.sold ?? 0;
        t.devIn = b.sol;
        t.devOut = b.out ?? 0;
        if (t.devBought > 0 && t.devSold / t.devBought >= 0.5) t.dumped = true;
      }
    }
    return true;
  }

  /** How the read-back of an adopted coin went; DexScreener's numbers stand in while it has not. */
  noteBackfill(mint: string, r: { ok: boolean; read: number; dex?: DexRead | null }): void {
    const t = this.tokens.get(mint);
    if (!t) return;
    t.backfillOk = r.ok || Boolean(t.backfillOk);
    t.tradesRead = (t.tradesRead ?? 0) + r.read;
    if (r.dex) t.dex = r.dex;
  }

  /**
   * An adopted coin's launch, read back oldest first and applied before its latest trades: how much was read. When the
   * read stopped short of the latest trades, what the first wallets and bundlers held and the churn are kept as of its
   * last trade, since the trades after it are not read.
   */
  noteLaunch(mint: string, r: { trades: number; to: number; whole: boolean }): void {
    const t = this.tokens.get(mint);
    if (!t || !t.adopted) return;
    // The last block read is closed now: the next trade applied is from much later, not the same block.
    this.closeBundleSlot(t);
    t.bslot = undefined;
    t.bpend = undefined;
    t.launchRead = { trades: r.trades, to: r.to, whole: r.whole };
    if (r.whole) return;
    const e = this.early(t);
    const held: Record<string, number> = {};
    for (const w of this.earlyWalletsOf(t)) {
      const b = t.buyers.get(w)!;
      held[w] = Math.max(0, (b.tok ?? 0) - Math.min(b.tok ?? 0, b.sold ?? 0));
    }
    t.launchRead.at = { earlyHeld: e.earlyHeld, washShare: e.washShare, held, bundlers: t.bundlers?.size ?? 0, bundleHeld: t.bundleHeld ?? 0, bundlePeak: t.bundlePeak ?? 0, bundledSol: t.bundledSol ?? 0 };
  }

  /** Past trades of a coin applied without moments, counters or the stream's heartbeat moving. */
  backfill(mint: string, trades: Array<{ ev: PumpEvent; tx?: string; slot?: number }>, now = Date.now()): number {
    if (!this.tokens.has(mint)) return 0;
    const heard = this.lastEventAt;
    const seen = this.seen.trades;
    this.quiet = true;
    let n = 0;
    try {
      const tsOf = (e: PumpEvent) => (e.kind === "trade" || e.kind === "swap" ? e.ts : 0);
      for (const { ev, tx, slot } of [...trades].sort((x, y) => tsOf(x.ev) - tsOf(y.ev))) {
        // A curve or Raydium trade names the coin; a PumpSwap swap names its pool, which must be this coin's.
        if (ev.kind === "trade" ? ev.mint !== mint : ev.kind !== "swap" || this.pools.get(ev.pool) !== mint) continue;
        this.apply(ev, now, tx, slot);
        n += 1;
        const t = this.tokens.get(mint);
        const ts = tsOf(ev);
        if (t && ts && ts < (t.readFrom ?? Infinity)) t.readFrom = ts;
      }
    } finally {
      this.quiet = false;
      this.lastEventAt = heard;
      this.seen.trades = seen;
    }
    return n;
  }

  /** When a coin was born and when its pool opened, and whether it was adopted (read since adoptedAt). */
  birthOf(mint: string): { poolOpenedAt: number; mintCreatedAt: number | null; adopted: boolean; adoptedAt: number | null } | null {
    const t = this.tokens.get(mint);
    if (!t) return null;
    return { poolOpenedAt: t.createdAt, mintCreatedAt: t.mintCreatedAt ?? null, adopted: Boolean(t.adopted), adoptedAt: t.adoptedAt ?? null };
  }

  /** The Raydium pools of launches the tape keeps from the last 48 hours, oldest first, for the stream to follow again after a restart. */
  raydiumPools(now = Date.now()): Array<{ pool: string; venue: Venue; createdAt: number }> {
    const out: Array<{ pool: string; venue: Venue; createdAt: number }> = [];
    for (const t of this.tokens.values()) {
      if (!t.venue || now - (t.adoptedAt ?? t.createdAt) > 48 * 3_600_000) continue;
      if (t.rayPool) out.push({ pool: t.rayPool, venue: t.venue, createdAt: t.adoptedAt ?? t.createdAt });
      if (t.gradPool && t.gradVenue) out.push({ pool: t.gradPool, venue: t.gradVenue, createdAt: t.adoptedAt ?? t.createdAt });
    }
    return out.sort((a, b) => a.createdAt - b.createdAt);
  }

  /** Adopted coins whose past trades were never read, for a retry after a restart. */
  unreadAdopted(): Array<{ mint: string; pool: string; kind: "raydium" | "pumpswap" | "curve"; venue?: Venue; poolVenue?: Venue }> {
    const out: Array<{ mint: string; pool: string; kind: "raydium" | "pumpswap" | "curve"; venue?: Venue; poolVenue?: Venue }> = [];
    for (const t of this.tokens.values()) {
      if (!t.adopted || t.backfillOk) continue;
      const from = t.adoptFrom ?? (t.rayPool ? { kind: "raydium" as const, pool: t.rayPool } : null);
      if (from) out.push({ mint: t.mint, pool: from.pool, kind: from.kind, ...(t.venue ? { venue: t.venue } : {}), ...(t.gradVenue && from.pool === t.gradPool ? { poolVenue: t.gradVenue } : {}) });
    }
    return out;
  }

  /**
   * An adopted coin whose launch was never read (adopted before launch reads, or the read failed): where it trades,
   * for a launch read now. Even when its trades read back reach its launch, the launch block is not known without it.
   */
  launchWanted(mint: string): { pool: string; kind: "raydium" | "pumpswap" | "curve"; venue?: Venue; poolVenue?: Venue } | null {
    const t = this.tokens.get(mint);
    if (!t || !t.adopted || t.launchRead) return null;
    const from = t.adoptFrom ?? (t.rayPool ? { kind: "raydium" as const, pool: t.rayPool } : null);
    return from ? { pool: from.pool, kind: from.kind, ...(t.venue ? { venue: t.venue } : {}), ...(t.gradVenue && from.pool === t.gradPool ? { poolVenue: t.gradVenue } : {}) } : null;
  }

  /**
   * A launch read late for an adopted coin already on the tape, merged under what the tape holds: the launch's trades
   * up to the oldest trade the tape already had (so none is counted twice) are replayed on a scratch tape the way a
   * launch is, then the tape's own record (the trades read back and every live trade since) is added on top. The first
   * buyers, the launch block, the bundlers and the dev's launch buy then come from the launch. Whole when the read
   * reached that oldest trade; otherwise the window's holdings and churn are kept as of its end, as on a fresh adoption.
   */
  mergeLaunch(mint: string, l: { creator: string; createdAt: number; createSlot: number | null; mintCreatedAt?: number | null; name?: string; symbol?: string; trades: Array<{ ev: PumpEvent; tx?: string; slot?: number }>; to: number; done: boolean }, now = Date.now()): { trades: number; whole: boolean } | null {
    const t = this.tokens.get(mint);
    if (!t || !t.adopted || t.launchRead) return null;
    const until = t.readFrom ?? t.adoptedAt ?? now;
    const tsOf = (e: PumpEvent) => (e.kind === "trade" || e.kind === "swap" ? e.ts : 0);
    const trades = l.trades.filter((x) => tsOf(x.ev) < until);
    const whole = l.done || l.to >= until;
    const from = t.adoptFrom ?? { kind: "raydium" as const, pool: t.rayPool ?? "" };
    const scratch = new PumpTape(this.unit);
    scratch.adoptToken({ mint, kind: from.kind, ...(t.venue ? { venue: t.venue } : {}), ...(t.gradVenue && from.pool === t.gradPool ? { poolVenue: t.gradVenue } : {}), ...(t.quote ? { quote: t.quote } : {}), ...(t.mayhem ? { mayhem: true } : {}), ...(t.supply ? { supply: t.supply } : {}), pool: from.pool, creator: l.creator, createdAt: l.createdAt, createSlot: l.createSlot }, t.adoptedAt ?? now);
    const n = scratch.backfill(mint, trades, now);
    scratch.noteLaunch(mint, { trades: n, to: Math.min(l.to, until), whole });
    const s = scratch.tokens.get(mint)!;

    // Who launched it and when, from the launch itself.
    if (l.creator && t.creator !== l.creator) {
      t.creator = l.creator;
      const mine = this.byCreator.get(l.creator) ?? [];
      if (!mine.includes(mint)) mine.push(mint);
      this.byCreator.set(l.creator, mine);
    }
    t.creatorPending = undefined;
    t.createdAt = l.createdAt;
    t.createSlot = l.createSlot;
    if (l.mintCreatedAt && l.mintCreatedAt < t.createdAt - 60_000) t.mintCreatedAt = l.mintCreatedAt;
    if (l.name && !t.name) t.name = l.name;
    if (l.symbol && !t.symbol) t.symbol = l.symbol;

    // The launch's buyers first, then the tape's own on top: a wallet in both has its trades added up.
    const buyers = new Map<string, Buyer>([...s.buyers].map(([w, b]) => [w, { ...b }]));
    const more = new Set([...(s.moreBuyers ?? []), ...(t.moreBuyers ?? [])]);
    for (const [w, b] of t.buyers) {
      const a = buyers.get(w);
      if (a) {
        const trades = (a.trades ?? a.buys) + (b.trades ?? b.buys);
        a.sol += b.sol;
        a.buys += b.buys;
        a.tok = (a.tok ?? 0) + (b.tok ?? 0);
        a.sold = (a.sold ?? 0) + (b.sold ?? 0);
        a.out = (a.out ?? 0) + (b.out ?? 0);
        a.trades = trades;
        a.peak = Math.max(a.peak ?? 0, b.peak ?? 0);
        if (a.exitAt === undefined && b.exitAt !== undefined && a.tok > 0 && a.sold >= a.tok * 0.9) a.exitAt = b.exitAt;
      } else if (buyers.size < BUYERS_FULL) buyers.set(w, { ...b });
      else if (more.size < BUYERS_MAX - BUYERS_FULL) more.add(hash32(w));
    }
    // A launch buyer's later trades the tape counted but could not put on them (they were not among its own first
    // buyers, so a sell landed on nobody): taken from the launch read where it reaches them, holdings only.
    for (const { ev } of l.trades) {
      if (tsOf(ev) < until || (ev.kind !== "trade" && ev.kind !== "swap")) continue;
      // The same for a launch bundler the tape did not know as one.
      const bag = !t.bundlers?.has(ev.user) ? s.bundlers?.get(ev.user) : undefined;
      if (bag) {
        const was = Math.max(0, bag.tok - bag.sold);
        if (ev.isBuy) bag.tok += ev.tokens;
        else bag.sold += ev.tokens;
        s.bundleHeld = Math.max(0, (s.bundleHeld ?? 0) + Math.max(0, bag.tok - bag.sold) - was);
      }
      if (t.buyers.has(ev.user) || !s.buyers.has(ev.user)) continue;
      const b = buyers.get(ev.user)!;
      b.trades = (b.trades ?? b.buys) + 1;
      if (ev.isBuy) {
        b.sol += ev.sol;
        b.buys += 1;
        b.tok = (b.tok ?? 0) + ev.tokens;
      } else {
        b.sold = (b.sold ?? 0) + ev.tokens;
        b.out = (b.out ?? 0) + ev.sol;
        if (b.exitAt === undefined && (b.tok ?? 0) > 0 && b.sold >= (b.tok ?? 0) * 0.9) b.exitAt = ev.ts;
      }
    }
    t.buyers = buyers;
    t.moreBuyers = more.size ? more : undefined;
    // The launch block from the whole read: the tape's own trades may already have started inside it.
    const launchBuys = new Map<string, number>();
    for (const { ev, slot } of l.trades) {
      if (ev.kind !== "trade" || !ev.isBuy || ev.user === l.creator || slot === undefined || l.createSlot === null || slot - l.createSlot > BUNDLE_SLOTS) continue;
      launchBuys.set(ev.user, (launchBuys.get(ev.user) ?? 0) + ev.tokens);
    }
    t.launchBuys = launchBuys;

    // Counts add up: the launch's trades come before every one the tape had.
    t.buys += s.buys;
    t.sells += s.sells;
    t.solIn += s.solIn;
    t.solOut += s.solOut;
    t.trades15m += s.trades15m;
    t.ammBuys += s.ammBuys;
    t.ammSells += s.ammSells;
    t.ammSolIn += s.ammSolIn;
    t.ammSolOut += s.ammSolOut;
    if (s.bumps) t.bumps = (t.bumps ?? 0) + s.bumps;
    if (s.cfCurve !== undefined) t.cfCurve = (t.cfCurve ?? 0) + s.cfCurve;
    if (s.cfPool !== undefined) t.cfPool = (t.cfPool ?? 0) + s.cfPool;
    if (s.cfEst) t.cfEst = true;
    if (s.tinyBuys) t.tinyBuys = (t.tinyBuys ?? 0) + s.tinyBuys;
    if ((s.maxBuy ?? 0) > (t.maxBuy ?? 0)) t.maxBuy = s.maxBuy;
    t.devBought += s.devBought;
    t.devSold += s.devSold;
    t.devIn = (t.devIn ?? 0) + (s.devIn ?? 0);
    t.devOut = (t.devOut ?? 0) + (s.devOut ?? 0);
    t.devFirstSellAt = s.devFirstSellAt ?? t.devFirstSellAt;
    if (s.devRebuy) t.devRebuy = true;
    if (s.dumped) {
      Object.assign(t, { dumped: true, dumpedAt: s.dumpedAt, capDump: s.capDump, capLow: s.capLow, capHigh: s.capHigh, heldAtDump: s.heldAtDump });
    } else if (!t.dumped && t.devBought > 0 && t.devSold / t.devBought >= 0.5) {
      t.dumped = true;
      t.dumpedAt = t.devFirstSellAt ?? null;
    }
    if (s.graduated) t.graduated = true;
    if (t.curveSol === null && s.curveSol !== null) [t.curveSol, t.curveAt] = [s.curveSol, s.curveAt];
    if (s.at5) t.at5 = s.at5;
    if (s.capFirst !== undefined) t.capFirst = s.capFirst;
    if ((s.capPeak ?? 0) > (t.capPeak ?? 0)) [t.capPeak, t.capPeakAt] = [s.capPeak, s.capPeakAt];
    // The launch's candles, then the tape's from the first minute after them.
    if (s.bars?.length) {
      const last = s.bars[s.bars.length - 6]!;
      const later: number[] = [];
      for (let i = 0; i + 5 < (t.bars?.length ?? 0); i += 6) if (t.bars![i]! > last) later.push(...t.bars!.slice(i, i + 6));
      const bars = [...s.bars, ...later];
      t.bars = bars.length > BARS_MAX * 6 ? bars.slice(bars.length - BARS_MAX * 6) : bars;
    }
    // Bundlers of the launch and of the trades the tape saw after it.
    if (s.bundlers?.size) {
      const bundlers = new Map(s.bundlers);
      for (const [w, b] of t.bundlers ?? []) if (!bundlers.has(w) && bundlers.size < BUNDLERS_MAX) bundlers.set(w, b);
      t.bundlers = bundlers;
      t.bundleHeld = (s.bundleHeld ?? 0) + (t.bundleHeld ?? 0);
      t.bundledSol = (s.bundledSol ?? 0) + (t.bundledSol ?? 0);
      t.bundlePeak = Math.max(s.bundlePeak ?? 0, t.bundlePeak ?? 0, t.bundleHeld);
    }
    if (s.readFrom !== undefined) t.readFrom = Math.min(s.readFrom, t.readFrom ?? Infinity);
    t.launchRead = s.launchRead;
    t.crew = undefined;
    // Its first-second wallets join the sniper lists, unless the launch is older than their two days.
    if (now - t.createdAt <= 2 * DAY_MS) for (const w of this.earlyWalletsOf(t)) this.noteEarly(w, mint, now);
    return { trades: n, whole };
  }

  /** Called on every moment, launches included: the long-memory store listens here. Must stay cheap. */
  onMoment?: (e: PulseEvent) => void;
  /** Every SOL-paired trade (curve and PumpSwap), for the per-wallet SOL ledger. Kept cheap: it runs on every trade. */
  onFill?: (wallet: string, mint: string, sol: number, isBuy: boolean, ts: number) => void;

  private emit(at: number, kind: PulseEvent["kind"], t: { mint: string; symbol: string; creator: string }, text: string, tx?: string): void {
    if (this.quiet) return;
    const symbol = t.symbol.replace(/\s+/g, " ").trim().slice(0, 16) || "?";
    const e: PulseEvent = { seq: ++this.pulseSeq, at, kind, mint: t.mint, symbol, text, creator: t.creator, ...(tx ? { tx } : {}) };
    this.pulse.push(e);
    this.onMoment?.(e);
    if (this.pulse.length > PULSE_KEEP) this.pulse.splice(0, this.pulse.length - PULSE_KEEP);
    if (kind !== "launch") {
      this.moments.push(e);
      if (this.moments.length > MOMENTS_MAX) this.moments.splice(0, this.moments.length - MOMENTS_MAX);
    }
  }

  /** Loud moments of the last two days, newest first, optionally by ticker, mint or kind. */
  momentsMatching(q: { symbol?: string; mint?: string; kind?: string; limit?: number }, now = Date.now()): PulseEvent[] {
    const sym = q.symbol?.replace(/^\$/, "").toLowerCase();
    const out: PulseEvent[] = [];
    for (let i = this.moments.length - 1; i >= 0 && out.length < (q.limit ?? 200); i--) {
      const e = this.moments[i]!;
      if (now - e.at > MOMENTS_KEEP_MS) break;
      if (sym && e.symbol.replace(/^\$/, "").toLowerCase() !== sym) continue;
      if (q.mint && e.mint !== q.mint) continue;
      if (q.kind && e.kind !== q.kind) continue;
      out.push(e);
    }
    return out;
  }

  /** What survives a restart: the loud moments and the sequence they were numbered in. */
  dump(now = Date.now()): string {
    return [...this.dumpChunks(now)].join("");
  }

  /** The same in pieces of a few thousand moments, so the save can hand the thread back between them (whole, 2 s). */
  *dumpChunks(now = Date.now(), size = 5_000): Generator<string> {
    const kept = this.moments.filter((e) => now - e.at <= MOMENTS_KEEP_MS);
    yield `{"pulseSeq":${this.pulseSeq},"moments":[`;
    for (let i = 0; i < kept.length; i += size) yield (i ? "," : "") + JSON.stringify(kept.slice(i, i + size)).slice(1, -1);
    yield "]}";
  }

  restore(json: string, now = Date.now()): void {
    try {
      const saved = JSON.parse(json) as { pulseSeq?: number; moments?: PulseEvent[] };
      this.pulseSeq = Math.max(this.pulseSeq, Number(saved.pulseSeq) || 0);
      this.moments = (saved.moments ?? []).filter((e) => e && now - e.at <= MOMENTS_KEEP_MS);
    } catch {
      /* a broken file starts the record afresh */
    }
  }

  private count(now: number, field: "launches" | "trades"): void {
    const sec = Math.floor(now / 1000);
    const b = this.seconds[sec % 60]!;
    if (b.sec !== sec) {
      b.sec = sec;
      b.launches = 0;
      b.trades = 0;
    }
    b[field] += 1;
  }

  /** Launches and trades seen in the last 60 seconds. */
  perMinute(now = Date.now()) {
    const sec = Math.floor(now / 1000);
    let launches = 0;
    let trades = 0;
    for (const b of this.seconds) {
      if (sec - b.sec < 60) {
        launches += b.launches;
        trades += b.trades;
      }
    }
    return { launches, trades };
  }

  /** Tape moments after a sequence number, oldest first. */
  pulseAfter(after: number, limit = 80): PulseEvent[] {
    const out = this.pulse.filter((e) => e.seq > after);
    return out.slice(-limit);
  }

  /** Keep every trade on this pool, whatever the tape knows of the token. */
  follow(mint: string, pool: string): void {
    if (!this.followed.has(pool)) this.followed.set(pool, { mint, swaps: [], txs: new Set() });
  }

  /** Trades on a followed token's pools after a sequence number, oldest first. */
  followedAfter(mint: string, after: number, limit = 50): FollowedSwap[] {
    const out: FollowedSwap[] = [];
    for (const f of this.followed.values()) if (f.mint === mint) out.push(...f.swaps.filter((s) => s.seq > after));
    return out.sort((a, b) => a.seq - b.seq).slice(-limit);
  }

  private noteFollowed(ev: Extract<PumpEvent, { kind: "swap" }>, now: number, tx?: string): void {
    const f = this.followed.get(ev.pool);
    if (!f) return;
    // The relay hands a restarted reader the last minute again: one trade, one entry.
    if (tx) {
      if (f.txs.has(tx)) return;
      f.txs.add(tx);
      if (f.txs.size > 2_000) f.txs = new Set([...f.txs].slice(-1_000));
    }
    // Sequence numbers are clock based, so a reader's cursor still holds after a restart.
    this.followSeq = Math.max(this.followSeq + 1, now);
    f.swaps.push({ seq: this.followSeq, mint: f.mint, pool: ev.pool, isBuy: ev.isBuy, sol: ev.sol, tokens: ev.tokens, user: ev.user, ts: ev.ts || now, poolSol: ev.poolSol, tx: tx ?? null });
    if (f.swaps.length > 600) f.swaps = f.swaps.slice(-300);
  }

  /** True while the stream is delivering; the agents only trust the tape then. */
  live(now = Date.now()): boolean {
    return this.connected && now - this.lastEventAt < 120_000;
  }

  apply(ev: PumpEvent, now = Date.now(), tx?: string, slot?: number): void {
    this.lastEventAt = now;
    // On BNB Chain and Base the event names a recipient, not the signer: no co-signing there.
    if (this.unit === "SOL" && tx && (ev.kind === "create" || ev.kind === "trade" || ev.kind === "swap") && ev.signers && ev.signers.length > 1) this.operators.cosigned(ev.signers, tx, now);
    if (ev.kind === "create") {
      if (this.tokens.has(ev.mint)) return;
      const createdAt = ev.ts ?? now;
      this.tokens.set(ev.mint, {
        mint: ev.mint,
        quote: ev.quote ?? null,
        ...(ev.mayhem ? { mayhem: true } : {}),
        ...(ev.venue ? { venue: ev.venue } : {}),
        ...(ev.platform ? { platform: ev.platform } : {}),
        ...(ev.supply ? { supply: ev.supply } : {}),
        ...(ev.pool && (ev.venue === "raydium" || ev.venue === "cpmm") ? { rayPool: ev.pool } : {}),
        ...(ev.uri ? { uri: ev.uri } : {}),
        ...(ev.print ? { print: ev.print.key, shape: ev.print.shape } : {}),
        name: ev.name,
        symbol: ev.symbol,
        creator: ev.creator,
        createdAt,
        buys: 0,
        sells: 0,
        buyers: new Map(),
        trades15m: 0,
        solIn: 0,
        solOut: 0,
        curveSol: null,
        devBought: 0,
        devSold: 0,
        devIn: 0,
        devOut: 0,
        capPeak: 0,
        graduated: false,
        dumped: false,
        dumpedAt: null,
        createSlot: slot ?? null,
        launchBuys: new Map(),
        pool: null,
        poolSol: null,
        poolPeak: null,
        drained: false,
        ammBuys: 0,
        ammSells: 0,
        ammSolIn: 0,
        ammSolOut: 0,
      });
      const mine = this.byCreator.get(ev.creator) ?? [];
      mine.push(ev.mint);
      this.byCreator.set(ev.creator, mine);
      if (ev.print) {
        this.prints.set(ev.print.key, ev.print);
        if (ev.print.shape) this.prints.set(ev.print.shape, ev.print);
        for (const k of [ev.print.key, ev.print.shape]) {
          if (!k) continue;
          const same = this.byPrint.get(k) ?? [];
          same.push(ev.mint);
          this.byPrint.set(k, same);
        }
      }
      const times = (this.launchesBy.get(ev.creator) ?? []).filter((t) => now - t < DAY_MS);
      times.push(createdAt);
      this.launchesBy.set(ev.creator, times);
      this.recent.unshift(ev.mint);
      if (this.recent.length > RECENT_KEEP) this.recent.length = RECENT_KEEP;
      this.seen.launches += 1;
      if (ev.venue) this.seen[ev.venue] = (this.seen[ev.venue] ?? 0) + 1;
      if (ev.venue === "raydium" || ev.venue === "cpmm") this.onPoolLaunch?.(ev.mint);
      this.count(now, "launches");
      if (times.length >= 5) this.emit(now, "serial", ev, `wallet's ${ordinal(times.length)} launch today`, tx);
      else this.emit(now, "launch", ev, "new launch", tx);
      if (this.tokens.size > MAX_TRACKED && now - this.prunedAt > 60_000) {
        this.prunedAt = now;
        this.prune(now);
      }
      return;
    }
    if (ev.kind === "swap") {
      this.noteFollowed(ev, now, tx);
      return this.swap(ev, now, tx, slot);
    }
    const t = this.tokens.get(ev.mint);
    // Trades on tokens launched before we started listening are not ours to judge.
    if (!t) return;
    // A trade in a Raydium or Meteora pool counts only in the pool a coin launched in or was adopted from, or the one
    // pool a launchpad coin graduated into: another pool of the same token is someone else's, even of the same kind
    // (a router can swap through two DLMM pools of one coin in one transaction).
    if (ev.kind === "trade" && ev.venue && ev.venue !== t.venue && !(ev.pool && ev.pool === t.gradPool)) return;
    if (ev.kind === "trade" && ev.venue && ev.venue === t.venue && t.rayPool && ev.pool && ev.pool !== t.rayPool) return;
    // A LaunchLab or Meteora coin's migration: it graduated, and trades on in that pool under the same coin.
    if (ev.kind === "pool" && ev.venue) {
      if (!t.venue || t.venue === ev.venue) return;
      if (!t.graduated) this.emit(now, "graduated", t, "graduated", tx);
      t.graduated = true;
      if (!t.gradPool) {
        t.gradPool = ev.pool;
        t.gradVenue = ev.venue;
      }
      return;
    }
    if (ev.kind === "complete" || ev.kind === "pool") {
      // Only the curve's end is a graduation: the complete event, or a pool opened once the curve sits at its end
      // (the complete event missed). Anyone can open a PumpSwap pool for a coin still on the curve; such a pool is
      // followed for its trades but graduates nothing.
      const done = ev.kind === "complete" || (!t.venue && !t.quote && (t.curveSol ?? 0) >= GRAD_CURVE_SOL);
      if (done) {
        if (!t.graduated) this.emit(now, "graduated", t, "graduated", tx);
        t.graduated = true;
      }
      if (ev.kind === "pool") {
        // The first pool after graduation is the migration's, the one we follow; another is a side pool.
        if (t.graduated) t.pool ??= ev.pool;
        this.pools.set(ev.pool, t.mint);
      }
      return;
    }
    this.seen.trades += 1;
    if (!this.quiet) this.count(now, "trades");
    // pump.fun's own curve, paired with SOL: the creator's cut, as the event says or estimated from the trade.
    if (!t.quote && !t.venue && !ev.venue) {
      if (ev.creatorFee === undefined) t.cfEst = true;
      t.cfCurve = (t.cfCurve ?? 0) + (ev.creatorFee ?? ev.sol * CURVE_CREATOR_FEE);
    }
    this.noteBundle(t, ev.user, ev.tokens, ev.sol, ev.isBuy, slot);
    if (this.onFill && inSol(t) && this.unit === "SOL") this.onFill(ev.user, t.mint, ev.sol, ev.isBuy, ev.ts || now);
    if (inSol(t)) this.noteCap(t, ev.sol, ev.tokens, ev.ts, ev.user, ev.isBuy);
    if (ev.ts - t.createdAt <= 15 * 60_000) t.trades15m += 1;
    // Five minutes in, the early and churn numbers are written down once, for the check's record.
    // Only a trade between 5 and 10 minutes in can stand for "five minutes in": a token first traded later (or one
    // launched before the tape knew these numbers) has no five-minute reading, and the record leaves it out.
    if (!t.at5 && ev.ts - t.createdAt >= 5 * 60_000 && ev.ts - t.createdAt < AT5_LATEST) {
      const { creatorCrew, ringWallets } = this.crewOf(t, now);
      t.at5 = { ...this.early(t), creatorCrew, ringWallets, at: ev.ts, curve: t.curveSol, trades: t.buys + t.sells, vol: t.solIn + t.solOut };
    }
    if (tx && this.pinned.has(t.mint)) t.lastTx = tx;
    // A buy and a sell by one wallet in one transaction is a bump bot, not a trader.
    if (tx) {
      if (t.last && t.last.tx === tx && t.last.user === ev.user && t.last.isBuy !== ev.isBuy) t.bumps = (t.bumps ?? 0) + 1;
      t.last = { tx, user: ev.user, isBuy: ev.isBuy };
    }
    const b = t.buyers.get(ev.user);
    if (b) b.trades = (b.trades ?? b.buys) + 1;
    if (ev.isBuy) {
      t.buys += 1;
      t.solIn += ev.sol;
      if (b) {
        b.sol += ev.sol;
        b.buys += 1;
        b.tok = (b.tok ?? 0) + ev.tokens;
        notePeak(b);
      } else if (t.buyers.size < BUYERS_FULL) {
        t.buyers.set(ev.user, { sol: ev.sol, buys: 1, tok: ev.tokens, sold: 0, out: 0, trades: 1, at: ev.ts, peak: ev.tokens });
        // An adopted coin older than the sniper lists' two days stays out of them: its launch is not one of those days'.
        if (ev.user !== t.creator && ev.ts - t.createdAt <= EARLY_MS && !(t.adopted && now - t.createdAt > 2 * DAY_MS)) this.noteEarly(ev.user, t.mint, now);
      }
      else if ((t.moreBuyers?.size ?? 0) < BUYERS_MAX - BUYERS_FULL) (t.moreBuyers ??= new Set()).add(hash32(ev.user));
      if (ev.user === t.creator) {
        t.devBought += ev.tokens;
        if (t.devIn !== undefined) t.devIn += ev.sol;
        if (t.devFirstSellAt !== undefined) t.devRebuy = true;
      } else if (t.createSlot !== null && slot !== undefined && slot - t.createSlot <= BUNDLE_SLOTS) {
        t.launchBuys.set(ev.user, (t.launchBuys.get(ev.user) ?? 0) + ev.tokens);
      }
      if (inSol(t)) {
        if (ev.sol > (t.maxBuy ?? 0)) t.maxBuy = ev.sol;
        if (ev.sol < TINY_BUY_SOL) t.tinyBuys = (t.tinyBuys ?? 0) + 1;
      }
      // Paired with another token, the amount is in that token, not SOL: no whale call on it.
      if (inSol(t) && ev.sol >= WHALE_SOL) this.emit(now, "whale", t, `+${ev.sol.toFixed(1)} ${this.unit} buy`, tx);
    } else {
      t.sells += 1;
      t.solOut += ev.sol;
      if (b) {
        b.sold = (b.sold ?? 0) + ev.tokens;
        b.out = (b.out ?? 0) + ev.sol;
        if (b.exitAt === undefined && (b.tok ?? 0) > 0 && b.sold >= (b.tok ?? 0) * 0.9) b.exitAt = ev.ts;
      }
      if (ev.user === t.creator) this.creatorSold(t, ev.tokens, ev.sol, ev.ts, now, tx);
    }
    // The curve lines the zoo grades by are pump.fun's; another launchpad's curve is not read against them.
    // A read-back applied after live trades must not wind the curve back to an older trade's level (an adopted coin
    // showed its 64 SOL peak long after it fell to nothing, 30 Nov).
    if (ev.curveSol !== null && !t.quote && !t.venue && ev.ts >= (t.curveAt ?? 0)) {
      t.curveSol = ev.curveSol;
      t.curveAt = ev.ts;
    }
    if (t.ring) t.ring.push(ev.ts - t.createdAt, ev.user, ev.isBuy, ev.sol, ev.tokens, t.curveSol !== null && !t.quote && !t.venue ? curvePrice(t.curveSol) : ev.tokens > 0 ? ev.sol / ev.tokens : 0);
    // A trade in the coin's own Raydium or Meteora pool says how much SOL the pool holds now; the latest one stands.
    if (ev.poolSol !== undefined && ev.pool && (ev.pool === t.gradPool || ev.pool === t.rayPool) && ev.ts >= (t.poolSolAt ?? 0)) {
      t.poolSol = ev.poolSol;
      t.poolSolAt = ev.ts;
      t.poolPeak = Math.max(t.poolPeak ?? 0, ev.poolSol);
    }
  }

  /** The market cap this trade's price puts on the token, in SOL; dust trades say nothing about the price. */
  private noteCap(t: Tracked, sol: number, tokens: number, ts: number, user: string, isBuy: boolean): void {
    if (t.capPeak === undefined || sol < 0.001 || tokens < 1) return;
    const cap = (sol / tokens) * supplyOf(t);
    if (!Number.isFinite(cap)) return;
    t.capNow = cap;
    barAdd(t, ts, cap, sol);
    this.noteTrade(t, [ts, sol, cap, user, isBuy ? 1 : 0]);
    if (!this.quiet) {
      const w = this.liveWatch.get(t.mint);
      if (w) {
        const trade = this.viewOf(t, [ts, sol, cap, user, isBuy ? 1 : 0]);
        for (const fn of w) fn({ ts, cap, sol, trade });
      }
    }
    if (ts - t.createdAt <= 1_000) t.capFirst = Math.max(t.capFirst ?? 0, cap);
    if (cap > t.capPeak) {
      t.capPeak = cap;
      t.capPeakAt = ts;
    }
    if (t.dumpedAt !== null && t.capDump !== undefined && ts > t.dumpedAt && ts - t.dumpedAt <= AFTER_DUMP_MS) {
      t.capLow = Math.min(t.capLow ?? cap, cap);
      t.capHigh = Math.max(t.capHigh ?? cap, cap);
    }
  }

  private creatorSold(t: Tracked, tokens: number, sol: number, ts: number, now: number, tx?: string): void {
    t.devFirstSellAt ??= ts;
    t.devSold += tokens;
    if (t.devOut !== undefined) t.devOut += sol;
    if (!t.dumped && t.devBought > 0 && t.devSold / t.devBought >= 0.5) {
      t.dumped = true;
      t.dumpedAt = ts;
      if (t.capPeak !== undefined && sol >= 0.001 && tokens >= 1) t.capDump = (sol / tokens) * supplyOf(t);
      let held = 0;
      for (const [w, b] of t.buyers) if (w !== t.creator && b.tok !== undefined && b.tok - (b.sold ?? 0) > 0) held += 1;
      t.heldAtDump = held;
      const pct = Math.round(Math.min(1, t.devSold / t.devBought) * 100);
      const sec = Math.max(0, Math.round((ts - t.createdAt) / 1000));
      const after = sec < 120 ? `${sec}s` : sec < 2 * 3600 ? `${Math.round(sec / 60)} min` : `${Math.round(sec / 3600)} h`;
      this.emit(now, "dump", t, `creator sold ${pct}% after ${after}`, tx);
    }
  }

  /**
   * Bundles over a token's whole life: buys are gathered per block, and a block where four or more wallets bought
   * marks them all. From then on every trade of theirs moves what the bundlers hold, and the peak is kept.
   */
  private noteBundle(t: Tracked, user: string, tokens: number, sol: number, isBuy: boolean, slot?: number): void {
    if (user === t.creator) return;
    if (slot !== undefined && slot !== t.bslot) {
      this.closeBundleSlot(t);
      t.bslot = slot;
      t.bpend = undefined;
    }
    const bag = t.bundlers?.get(user);
    if (bag) {
      const before = Math.max(0, bag.tok - bag.sold);
      if (isBuy) {
        bag.tok += tokens;
        t.bundledSol = (t.bundledSol ?? 0) + sol;
      } else bag.sold += tokens;
      t.bundleHeld = Math.max(0, (t.bundleHeld ?? 0) + Math.max(0, bag.tok - bag.sold) - before);
      t.bundlePeak = Math.max(t.bundlePeak ?? 0, t.bundleHeld);
    }
    if (!isBuy || slot === undefined) return;
    const p = (t.bpend ??= new Map()).get(user) ?? { tok: 0, sol: 0 };
    // A wallet already marked has its buy counted above; here it only counts toward the block's crowd.
    if (!bag) ((p.tok += tokens), (p.sol += sol));
    t.bpend.set(user, p);
  }

  private closeBundleSlot(t: Tracked): void {
    const pend = t.bpend;
    if (!pend || pend.size < BUNDLE_MIN) return;
    // Bots churning dust through a busy pool also land four to a block; a bundle has to move real supply.
    let took = 0;
    for (const p of pend.values()) took += p.tok;
    if (took < supplyOf(t) * BUNDLE_MIN_SHARE) return;
    const bundlers = (t.bundlers ??= new Map());
    for (const [user, p] of pend) {
      if (bundlers.has(user) || bundlers.size >= BUNDLERS_MAX) continue;
      bundlers.set(user, { tok: p.tok, sold: 0 });
      t.bundleHeld = (t.bundleHeld ?? 0) + p.tok;
      t.bundledSol = (t.bundledSol ?? 0) + p.sol;
    }
    t.bundlePeak = Math.max(t.bundlePeak ?? 0, t.bundleHeld ?? 0);
  }

  /**
   * A coin as a call on it is followed: its cap in SOL now, where it stands by the lines the zoo grades by (alive,
   * dead, or between the two), and when the dev dumped. Null when the tape does not hold it, or it trades against
   * something other than SOL.
   */
  callLook(mint: string): { capSol: number | null; state: "alive" | "dead" | "between"; dumpedAt: number | null } | null {
    const t = this.tokens.get(mint);
    if (!t || !inSol(t)) return null;
    // On pump.fun's curve the cap follows from the SOL in it; anywhere else the last trade says it.
    const capSol = !t.graduated && !t.venue ? curveCapOf(t.curveSol ?? 0) : (t.capNow ?? null);
    let state: "alive" | "dead" | "between" = "between";
    if (t.graduated) {
      if (t.poolSol !== null) state = t.poolSol >= POOL_ALIVE_SOL ? "alive" : t.poolSol < POOL_DEAD_SOL ? "dead" : "between";
    } else if (!t.venue) {
      const cap = curveCapOf(t.curveSol ?? 0);
      state = cap >= CURVE_ALIVE_SOL ? "alive" : cap < CURVE_DEAD_SOL ? "dead" : "between";
    }
    return { capSol, state, dumpedAt: t.dumpedAt };
  }

  /** The cap (SOL) the curve stood at at the minute-five reading, for the lab's entries; null without that reading. */
  capAt5Of(mint: string): number | null {
    const c = this.tokens.get(mint)?.at5?.curve;
    return c == null ? null : curveCapOf(c);
  }

  /** A coin's highest cap (SOL) and when it was made, for grading the odds; null when the tape no longer holds it. */
  peakOf(mint: string): { peak: number; at: number } | null {
    const t = this.tokens.get(mint);
    if (!t || t.capPeak === undefined) return null;
    return { peak: t.capPeak, at: t.capPeakAt ?? 0 };
  }

  /** The cap the last trade put on a token, in SOL; null before a trade priced it. */
  capNow(mint: string): number | null {
    return this.tokens.get(mint)?.capNow ?? null;
  }

  /**
   * The feed is showing this coin: the first time, the cap goes on it for good. A coin that was already out before
   * stamps were kept gets none, its first showing was not seen.
   */
  noteShown(mint: string, capSol: number | null, now = Date.now()): { at: number; capSol: number } | null {
    const t = this.tokens.get(mint);
    if (!t) return null;
    if (t.feedAt === undefined && capSol !== null && capSol > 0 && t.createdAt >= this.feedSince) {
      t.feedAt = now;
      t.feedCap = Math.round(capSol * 10) / 10;
    }
    return t.feedAt !== undefined && t.feedCap !== undefined ? { at: t.feedAt, capSol: t.feedCap } : null;
  }

  /** Who launched it, without building the coin's facts (the feed folds a creator's runs by this). */
  creatorOf(mint: string): string | undefined {
    return this.tokens.get(mint)?.creator;
  }

  /** Changes whenever the coin trades, graduates or its pool drains: the feed reuses a row while this stays the same. */
  changeKey(mint: string): string | null {
    const t = this.tokens.get(mint);
    if (!t) return null;
    return `${t.buys}|${t.sells}|${t.ammBuys}|${t.ammSells}|${t.graduated ? 1 : 0}|${t.drained ? 1 : 0}|${t.pool ?? ""}`;
  }

  /** A token's main pool, to read its balance from the chain. */
  poolOf(mint: string): string | null {
    return this.tokens.get(mint)?.pool ?? null;
  }

  /** What the pool holds, read from the chain: replaces the last trade's reading, and a drain shows up at once. */
  notePoolSol(mint: string, sol: number, now = Date.now()): void {
    const t = this.tokens.get(mint);
    if (!t) return;
    t.poolSol = sol;
    t.poolPeak = Math.max(t.poolPeak ?? 0, sol);
    if (!t.drained && t.poolPeak >= DRAIN_MIN_PEAK && sol < t.poolPeak * DRAIN_SHARE) {
      t.drained = true;
      this.emit(now, "drained", t, `pool drained to ${sol.toFixed(1)} ${this.unit} after graduation`);
    }
  }

  /** The PumpSwap pools the tape follows, for the stream's pool filter. Sorted, so an unchanged set reads the same. */
  poolAddresses(): string[] {
    return [...this.pools.keys()].sort();
  }

  /** The token a followed pool trades, when the tape knows the pool. */
  mintOfPool(pool: string): string | null {
    return this.pools.get(pool) ?? null;
  }

  /** Starts the per-trade record of a radar candidate (until takeTrades); cheap, only ~60 coins a day. */
  watchTrades(mint: string): boolean {
    const t = this.tokens.get(mint);
    if (!t || t.quote) return false;
    t.ring ??= new TradeRing();
    return true;
  }

  /** A candidate's recorded trades, and the record stopped. Empty when it was never watched. */
  takeTrades(mint: string): TradeRow[] {
    const t = this.tokens.get(mint);
    if (!t?.ring) return [];
    const rows = t.ring.rows();
    t.ring = undefined;
    return rows;
  }

  /** The first buyers still holding, biggest position first, from the trades the tape saw: candidates for a holders read. */
  /** One wallet in one coin: when it first bought, and whether it has sold out since. Null when the tape has no record of it. */
  buyerOf(mint: string, wallet: string): { at: number | null; soldOut: boolean; exitAt: number | null } | null {
    const b = this.tokens.get(mint)?.buyers.get(wallet);
    if (!b) return null;
    return { at: b.at ?? null, soldOut: b.exitAt !== undefined, exitAt: b.exitAt ?? null };
  }

  /** Every buyer's tokens bought less sold on the tape, and the creator: for the radar's transfer stop. */
  netTokensOf(mint: string): { net: Map<string, number>; creator: string | null } {
    const t = this.tokens.get(mint);
    const net = new Map<string, number>();
    if (!t) return { net, creator: null };
    for (const [wallet, b] of t.buyers) net.set(wallet, (b.tok ?? 0) - (b.sold ?? 0));
    return { net, creator: t.creator ?? null };
  }

  /**
   * The first buyers by their first buy, the creator left out: wallet, ms after launch, SOL in, tokens bought, and
   * whether they still hold. For the radar's slim buyer record and its first-30-holding count.
   */
  firstBuyersOf(mint: string, limit = 100): Array<{ wallet: string; afterMs: number; sol: number; tok: number; holding: boolean }> {
    const t = this.tokens.get(mint);
    if (!t) return [];
    const out: Array<{ wallet: string; afterMs: number; sol: number; tok: number; holding: boolean }> = [];
    for (const [wallet, b] of t.buyers) {
      if (wallet === t.creator || b.at === undefined) continue;
      out.push({ wallet, afterMs: Math.max(0, b.at - t.createdAt), sol: b.sol, tok: b.tok ?? 0, holding: b.exitAt === undefined && (b.tok ?? 0) - (b.sold ?? 0) > 0 });
    }
    return out.sort((x, y) => x.afterMs - y.afterMs).slice(0, limit);
  }

  /** The biggest buyers by what they took at most, the creator left out: who a hand spread over many wallets would be. */
  bigBuyersOf(mint: string, limit = 24): Array<{ wallet: string; took: number; held: number; at?: number }> {
    const t = this.tokens.get(mint);
    if (!t) return [];
    const supply = supplyOf(t);
    return [...t.buyers.entries()]
      .filter(([w]) => w !== t.creator)
      .map(([wallet, b]) => ({ wallet, took: tookOf(b, supply) / supply, held: Math.max(0, (b.tok ?? 0) - (b.sold ?? 0)) / supply, ...(b.at ? { at: b.at } : {}) }))
      .filter((b) => b.took >= 0.005)
      .sort((a, b) => b.took - a.took)
      .slice(0, limit);
  }

  positionsOf(mint: string, limit = 40): string[] {
    const t = this.tokens.get(mint);
    if (!t) return [];
    return [...t.buyers.entries()]
      .map(([w, b]) => [w, (b.tok ?? 0) - (b.sold ?? 0)] as const)
      .filter(([, v]) => v > 0)
      .sort((a, b) => b[1] - a[1])
      .slice(0, limit)
      .map(([w]) => w);
  }

  /** Life after the curve: trades on the PumpSwap pools of tokens we watched launch. */
  private swap(ev: Extract<PumpEvent, { kind: "swap" }>, now: number, tx?: string, slot?: number): void {
    const mint = this.pools.get(ev.pool);
    const t = mint ? this.tokens.get(mint) : undefined;
    if (!t) return;
    if (tx && this.pinned.has(t.mint)) t.lastTx = tx;
    this.seen.trades += 1;
    if (!this.quiet) this.count(now, "trades");
    if (ev.creatorFee === undefined) t.cfEst = true;
    t.cfPool = (t.cfPool ?? 0) + (ev.creatorFee ?? ev.sol * POOL_CREATOR_FEE);
    this.noteBundle(t, ev.user, ev.tokens, ev.sol, ev.isBuy, slot);
    if (this.onFill && inSol(t) && this.unit === "SOL") this.onFill(ev.user, t.mint, ev.sol, ev.isBuy, ev.ts || now);
    this.noteCap(t, ev.sol, ev.tokens, ev.ts, ev.user, ev.isBuy);
    if (t.ring && ev.tokens > 0) t.ring.push(ev.ts - t.createdAt, ev.user, ev.isBuy, ev.sol, ev.tokens, ev.sol / ev.tokens);
    // Trades on a side pool still count, but only the main pool says how much SOL is left.
    if (ev.pool === t.pool) {
      t.poolSol = ev.poolSol;
      t.poolPeak = Math.max(t.poolPeak ?? 0, ev.poolSol);
    }
    // A graduated pool opens with about 85 SOL. Down to a fifth of its best, the liquidity has left: announced once.
    // Drained is what the pool is, not what it once was: back to half its best, it is a live pool again.
    if (ev.pool === t.pool && t.drained && t.poolPeak !== null && ev.poolSol >= t.poolPeak * DRAIN_RECOVERED) t.drained = false;
    if (ev.pool === t.pool && !t.drained && t.poolPeak !== null && t.poolPeak >= DRAIN_MIN_PEAK && ev.poolSol < t.poolPeak * DRAIN_SHARE) {
      t.drained = true;
      this.emit(now, "drained", t, `pool drained to ${ev.poolSol.toFixed(1)} ${this.unit} after graduation`, tx);
    }
    // A first buyer still trading it in the pool: what they hold moves, the curve's churn numbers do not.
    const b = t.buyers.get(ev.user);
    if (ev.isBuy) {
      t.ammBuys += 1;
      t.ammSolIn += ev.sol;
      if (b) {
        b.tok = (b.tok ?? 0) + ev.tokens;
        notePeak(b);
      }
      if (ev.user === t.creator && t.devIn !== undefined) t.devIn += ev.sol;
      if (ev.user === t.creator && t.devFirstSellAt !== undefined) t.devRebuy = true;
      if (ev.sol >= WHALE_SOL && t.graduated) this.emit(now, "whale", t, `+${ev.sol.toFixed(1)} ${this.unit} buy after graduation`, tx);
    } else {
      t.ammSells += 1;
      t.ammSolOut += ev.sol;
      if (b) {
        b.sold = (b.sold ?? 0) + ev.tokens;
        if (b.exitAt === undefined && (b.tok ?? 0) > 0 && b.sold >= (b.tok ?? 0) * 0.9) b.exitAt = ev.ts;
      }
      if (ev.user === t.creator) this.creatorSold(t, ev.tokens, ev.sol, ev.ts, now, tx);
    }
  }

  /**
   * The whole tape, so a restart (a deploy) does not forget two days of launches, creators and pools.
   * Maps become arrays; what can be rebuilt (creators' mints, pools) is rebuilt on load.
   */
  snapshot(): string {
    return [...this.snapshotChunks()].join("");
  }

  /**
   * The same snapshot in pieces of a few hundred tokens, so the five-minute save can hand the event loop back between
   * them: written whole, half a gigabyte of JSON held every request for as long as it took to build.
   */
  *snapshotChunks(size = 300): Generator<string> {
    // Buyers and bundlers as short number lists (tape-file.ts): the field names were most of a 553 MB file.
    const list = [...this.tokens.values()];
    yield '{"v":2,"tokens":[';
    // A piece ends at `size` tokens or at about 20k buyers, whichever comes first: one busy coin holds tens of thousands.
    for (let i = 0, end = 0; i < list.length; i = end) {
      let weight = 0;
      end = i;
      while (end < list.length && end - i < size && (end === i || weight < 5_000)) weight += list[end++]!.buyers.size + 1;
      const part = list.slice(i, end).map((t) => ({ ...t, last: undefined, crew: undefined, tape: undefined, recent: undefined, recentFrom: undefined, buyers: [...t.buyers].map(([w, b]) => [w, ...encodeBuyer(b)]), moreBuyers: t.moreBuyers ? [...t.moreBuyers] : undefined, launchBuys: [...t.launchBuys], bundlers: t.bundlers ? [...t.bundlers].map(([w, b]) => [w, ...encodeBundler(b)]) : undefined, bpend: undefined, bslot: undefined, bars: t.bars?.map((v, j) => (j % 6 === 0 ? v : Number(v.toPrecision(5)))) }));
      // The array's own brackets come off: the pieces are joined into one array in the file.
      yield (i ? "," : "") + JSON.stringify(part).slice(1, -1);
    }
    // The rest, each long list in pieces too.
    const pieces = function* (key: string, arr: unknown[], first = false): Generator<string> {
      yield `${first ? "" : ","}"${key}":[`;
      for (let i = 0; i < arr.length; i += 5_000) yield (i ? "," : "") + JSON.stringify(arr.slice(i, i + 5_000)).slice(1, -1);
      yield "]";
    };
    yield "],";
    yield* pieces("launchesBy", [...this.launchesBy], true);
    yield* pieces("recent", this.recent);
    yield* pieces("prints", [...this.prints].filter(([k]) => this.byPrint.has(k)));
    yield* pieces("cosigners", this.operators.snapshot());
    const rest = JSON.stringify({ seen: this.seen, bundleSince: this.bundleSince, feedSince: this.feedSince });
    yield `,${rest.slice(1)}`;
  }

  load(json: string | Buffer, now = Date.now()): number {
    try {
      const saved = decodeTape(typeof json === "string" ? (JSON.parse(json) as Record<string, unknown>) : readTapeBuffer(json)) as {
        v?: number;
        tokens?: Array<Omit<Tracked, "buyers" | "moreBuyers" | "launchBuys" | "pool" | "poolSol" | "poolPeak" | "drained" | "ammBuys" | "ammSells" | "ammSolIn" | "ammSolOut" | "bundlers"> & Partial<Omit<Tracked, "bundlers">> & { buyers: [string, Buyer][]; moreBuyers?: number[]; launchBuys: [string, number][]; bundlers?: [string, { tok: number; sold: number }][] }>;
        launchesBy?: [string, number[]][];
        recent?: string[];
        seen?: { launches: number; trades: number; launchlab?: number; dbc?: number; raydium?: number; cpmm?: number; damm?: number; dlmm?: number; fourmeme?: number; flap?: number; clanker?: number };
        bundleSince?: number;
        feedSince?: number;
        prints?: [string, ToolPrint][];
        cosigners?: Parameters<Operators["load"]>[0];
      };
      if (saved.v !== 1) return 0;
      for (const [k, p] of saved.prints ?? []) this.prints.set(k, p);
      // "cosign" in older snapshots read event users as signers, which they are not always: those links are dropped.
      this.operators.load(saved.cosigners);
      // A snapshot from before bundles were read: they are read from now on.
      this.bundleSince = saved.bundleSince ?? now;
      this.feedSince = saved.feedSince ?? now;
      for (const s of saved.tokens ?? []) {
        if (!s?.mint || (now - (s.adoptedAt ?? s.createdAt) > KEEP_MS && !this.pinned.has(s.mint)) || this.tokens.has(s.mint)) continue;
        // Fields added after a snapshot was written start empty.
        const t: Tracked = {
          ...s,
          // A trade record comes back from JSON as a bare object, not a TradeRing: it starts again on the next watch.
          ring: undefined,
          pool: s.pool ?? null,
          poolSol: s.poolSol ?? null,
          poolPeak: s.poolPeak ?? null,
          drained: s.drained ?? false,
          ammBuys: s.ammBuys ?? 0,
          ammSells: s.ammSells ?? 0,
          ammSolIn: s.ammSolIn ?? 0,
          ammSolOut: s.ammSolOut ?? 0,
          buyers: new Map(s.buyers ?? []),
          moreBuyers: s.moreBuyers?.length ? new Set(s.moreBuyers) : undefined,
          launchBuys: new Map(s.launchBuys ?? []),
          bundlers: s.bundlers ? new Map(s.bundlers) : undefined,
        };
        this.tokens.set(t.mint, t);
        if (t.pool) this.pools.set(t.pool, t.mint);
        // A pinned coin is weeks old: it is not one of its creator's or its print's last two days.
        if (this.pinned.has(t.mint)) continue;
        const mine = this.byCreator.get(t.creator) ?? [];
        mine.push(t.mint);
        this.byCreator.set(t.creator, mine);
        if (t.pool) this.pools.set(t.pool, t.mint);
        for (const k of [t.print, t.shape]) {
          if (!k) continue;
          const same = this.byPrint.get(k) ?? [];
          same.push(t.mint);
          this.byPrint.set(k, same);
        }
      }
      for (const mints of this.byPrint.values()) mints.sort((a, b) => this.tokens.get(a)!.createdAt - this.tokens.get(b)!.createdAt);
      for (const mints of this.byCreator.values()) mints.sort((a, b) => this.tokens.get(a)!.createdAt - this.tokens.get(b)!.createdAt);
      // Who sniped what is in the buyers already: the per-wallet lists are rebuilt in launch order.
      this.earlyBy.clear();
      for (const t of [...this.tokens.values()].sort((a, b) => a.createdAt - b.createdAt)) {
        if (this.pinned.has(t.mint)) continue;
        for (const w of this.earlyWalletsOf(t)) {
          const list = this.earlyBy.get(w) ?? [];
          list.push(t.mint);
          if (list.length > EARLY_KEEP) list.shift();
          this.earlyBy.set(w, list);
        }
      }
      for (const [creator, times] of saved.launchesBy ?? []) {
        const kept = times.filter((x) => now - x < DAY_MS);
        if (kept.length) this.launchesBy.set(creator, kept);
      }
      this.recent = [...(saved.recent ?? []).filter((m) => this.tokens.has(m)), ...this.recent.filter((m) => !(saved.recent ?? []).includes(m))].slice(0, RECENT_KEEP);
      if (saved.seen) {
        const add = (k: Venue) => (this.seen[k] ?? 0) + (saved.seen![k] ?? 0);
        this.seen = { launches: this.seen.launches + saved.seen.launches, trades: this.seen.trades + saved.seen.trades, launchlab: add("launchlab"), dbc: add("dbc"), ...(add("raydium") ? { raydium: add("raydium") } : {}), ...(add("cpmm") ? { cpmm: add("cpmm") } : {}), ...(add("fourmeme") ? { fourmeme: add("fourmeme") } : {}), ...(add("flap") ? { flap: add("flap") } : {}), ...(add("clanker") ? { clanker: add("clanker") } : {}) };
      }
      return this.tokens.size;
    } catch {
      return 0;
    }
  }

  /** Keep this mint past the two-day window. Set before load() so a saved copy is restored too. */
  pin(mint: string): void {
    this.pinned.add(mint);
  }

  isPinned(mint: string): boolean {
    return this.pinned.has(mint);
  }

  /** The newest transaction a pinned coin's record holds. */
  lastTxOf(mint: string): string | null {
    return this.tokens.get(mint)?.lastTx ?? null;
  }

  /** A pinned mint read on another tape (a replay of its whole life) taken over by this one, with its pools. */
  adopt(from: PumpTape, mint: string): boolean {
    const t = from.tokens.get(mint);
    if (!t || !this.pinned.has(mint)) return false;
    this.tokens.set(mint, t);
    for (const [pool, m] of from.pools) if (m === mint) this.pools.set(pool, mint);
    if (t.pool) this.pools.set(t.pool, mint);
    return true;
  }

  prune(now = Date.now()): void {
    for (const [mint, t] of this.tokens) if (now - (t.adoptedAt ?? t.createdAt) > KEEP_MS && !this.pinned.has(mint)) this.tokens.delete(mint);
    for (const [pool, mint] of this.pools) if (!this.tokens.has(mint)) this.pools.delete(pool);
    for (const [creator, mints] of this.byCreator) {
      const kept = mints.filter((m) => this.tokens.has(m));
      if (kept.length) this.byCreator.set(creator, kept);
      else this.byCreator.delete(creator);
    }
    for (const [creator, times] of this.launchesBy) {
      const kept = times.filter((x) => now - x < DAY_MS);
      if (kept.length) this.launchesBy.set(creator, kept);
      else this.launchesBy.delete(creator);
    }
    this.recent = this.recent.filter((m) => this.tokens.has(m));
    for (const [key, mints] of this.byPrint) {
      const kept = mints.filter((m) => this.tokens.has(m));
      if (kept.length) this.byPrint.set(key, kept);
      else {
        this.byPrint.delete(key);
        this.prints.delete(key);
      }
    }
  }

  /**
   * What the tape knows about the tool print a launch was made with: how many launches and wallets share it, and how
   * many of those launches (ten minutes old or more) their creators dumped. Null for a launch with no print.
   */
  printOf(mint: string, now = Date.now()): PrintRecord | null {
    const key = this.tokens.get(mint)?.print;
    return key ? this.printRecord(key, now) : null;
  }

  /**
   * The operator behind a wallet: the wallets it signed transactions with, and what those other wallets launched on
   * the tape and dumped. Null when the wallet never signed next to another.
   */
  operatorOf(wallet: string, now = Date.now()): (OperatorRecord & { root: string; members: string[] }) | null {
    const op = this.operators.of(wallet);
    if (!op) return null;
    let launches = 0;
    let settled = 0;
    let dumped = 0;
    for (const m of op.members) {
      if (m === wallet) continue;
      for (const mint of this.byCreator.get(m) ?? []) {
        const t = this.tokens.get(mint);
        if (!t) continue;
        launches += 1;
        if (now - t.createdAt < 10 * 60_000) continue;
        settled += 1;
        if (t.dumped) dumped += 1;
      }
    }
    return { root: op.root, wallets: op.wallets, members: op.members, launches, settled, dumped };
  }

  /** The same for the launch's tool shape: the build without its fee amounts. */
  shapeOf(mint: string, now = Date.now()): PrintRecord | null {
    const key = this.tokens.get(mint)?.shape;
    return key ? this.printRecord(key, now) : null;
  }

  /**
   * The prints and shapes behind the most launches from several wallets, worst first by how many of their settled
   * launches dumped: where the wallet-swapping farms are. Common launchers are left out.
   */
  topPrints(limit = 20, now = Date.now()): PrintRecord[] {
    const out: PrintRecord[] = [];
    for (const key of this.byPrint.keys()) {
      const r = this.printRecord(key, now);
      if (r && !r.common && r.wallets >= 3 && r.settled >= 5) out.push(r);
    }
    // A shape whose launches are all one exact print says nothing more than that print: keep the print.
    const kept = out.filter((r) => !r.key.startsWith("s") || !out.some((o) => !o.key.startsWith("s") && o.print.shape === r.key && o.launches === r.launches));
    return kept.sort((a, b) => b.dumped / b.settled - a.dumped / a.settled || b.wallets - a.wallets).slice(0, limit);
  }

  /**
   * A print's record, kept five seconds per key: the print feed asks for up to 2,000 launches a minute and most share
   * one common print with tens of thousands of launches, each ask a walk over all of them (1.4 s a tick on north).
   */
  printRecord(key: string, now = Date.now()): PrintRecord | null {
    const had = this.printKept.get(key);
    if (had && Math.abs(now - had.at) < CREATOR_KEEP_MS) return had.v;
    if (this.printKept.size > 20_000) this.printKept.clear();
    const v = this.printRead(key, now);
    this.printKept.set(key, { at: now, v });
    return v;
  }

  private readonly printKept = new Map<string, { at: number; v: PrintRecord | null }>();

  private printRead(key: string, now: number): PrintRecord | null {
    const print = this.prints.get(key);
    const mints = this.byPrint.get(key);
    if (!print || !mints) return null;
    const wallets = new Set<string>();
    let settled = 0;
    let dumped = 0;
    for (const m of mints) {
      const t = this.tokens.get(m);
      if (!t) continue;
      wallets.add(t.creator);
      if (now - t.createdAt < 10 * 60_000) continue;
      settled += 1;
      if (t.dumped) dumped += 1;
    }
    return { key, print, launches: mints.length, wallets: wallets.size, settled, dumped, common: wallets.size >= COMMON_WALLETS };
  }

  /** The launches made with one print, newest first: mint, symbol, creator, when, and whether the creator dumped. */
  printLaunches(key: string, limit = 20): Array<{ mint: string; symbol: string; creator: string; createdAt: number; dumped: boolean }> {
    const mints = this.byPrint.get(key) ?? [];
    const out = [];
    for (let i = mints.length - 1; i >= 0 && out.length < limit; i--) {
      const t = this.tokens.get(mints[i]!);
      if (t) out.push({ mint: t.mint, symbol: t.symbol, creator: t.creator, createdAt: t.createdAt, dumped: t.dumped });
    }
    return out;
  }

  private noteEarly(wallet: string, mint: string, now: number): void {
    const list = this.earlyBy.get(wallet) ?? [];
    if (list[list.length - 1] !== mint) list.push(mint);
    if (list.length > EARLY_KEEP) list.splice(0, list.length - EARLY_KEEP);
    this.earlyBy.set(wallet, list);
    // Launches older than the tape fall out of the lists every ten minutes, not on every buy.
    if (now - this.earlyPrunedAt > 10 * 60_000) {
      this.earlyPrunedAt = now;
      for (const [w, mints] of this.earlyBy) {
        const kept = mints.filter((m) => this.tokens.has(m));
        if (kept.length) this.earlyBy.set(w, kept);
        else this.earlyBy.delete(w);
      }
    }
  }

  /** The wallets in a token's first seconds, the creator left out. */
  private earlyWalletsOf(t: Tracked): string[] {
    const out: string[] = [];
    for (const [w, b] of t.buyers) if (w !== t.creator && b.at !== undefined && b.at - t.createdAt <= EARLY_MS) out.push(w);
    return out;
  }

  /**
   * Who the first-second buyers are across launches. Wallets that keep sniping one creator's launches are that
   * creator's (funded through an exchange or not, the pattern gives them away); wallets that keep sniping together
   * are one operator; wallets that snipe everything are bots waiting to sell into the first real buyers.
   */
  /** What the creator's crew and ring wallets (read by crewOf just before) still hold of the supply. */
  private crewHeldOf(t: Tracked): number {
    const m = t.crew?.members;
    if (!m) return 0;
    let held = 0;
    const at = t.launchRead?.at;
    for (const w of new Set([...m.crew, ...m.ring])) {
      const b = t.buyers.get(w);
      if (at) held += at.held[w] ?? 0;
      else if (b) held += Math.max(0, (b.tok ?? 0) - (b.sold ?? 0));
    }
    return Math.round(Math.min(1, held / supplyOf(t)) * 1000) / 1000;
  }

  private crewOf(t: Tracked, now: number): Crew {
    if (t.crew && now - t.crew.at < 60_000) return t.crew.counts;
    const early = this.earlyWalletsOf(t);
    const theirs = new Set((this.byCreator.get(t.creator) ?? []).filter((m) => m !== t.mint));
    const others = new Map(early.map((w) => [w, new Set((this.earlyBy.get(w) ?? []).filter((m) => m !== t.mint))]));
    const crewSet = new Set<string>();
    const serialSet = new Set<string>();
    const inRing = new Set<string>();
    for (const w of early) {
      const mints = others.get(w)!;
      let mine = 0;
      for (const m of mints) if (theirs.has(m)) mine += 1;
      // A bot that snipes everything lands on a busy creator's launches by chance; a crew wallet snipes mostly theirs.
      if (mine >= 2 && mine / mints.size >= 0.5) crewSet.add(w);
      if (mints.size >= SERIAL_SNIPES) serialSet.add(w);
    }
    // Pairs only among the first 30, to keep this cheap on a crowded launch.
    const head = early.slice(0, 30);
    for (let i = 0; i < head.length; i++) {
      const a = others.get(head[i]!)!;
      if (a.size < RING_TOGETHER) continue;
      for (let j = i + 1; j < head.length; j++) {
        const b = others.get(head[j]!)!;
        if (b.size < RING_TOGETHER) continue;
        const [small, big] = a.size < b.size ? [a, b] : [b, a];
        let together = 0;
        for (const m of small) if (big.has(m)) together += 1;
        // Two bots that snipe everything meet all the time; a ring is two wallets that mostly snipe together.
        if (together >= RING_TOGETHER && together / big.size >= 0.5) {
          inRing.add(head[i]!);
          inRing.add(head[j]!);
        }
      }
    }
    t.crew = { at: now, counts: { creatorCrew: crewSet.size, ringWallets: inRing.size, serialSnipers: serialSet.size }, members: { crew: crewSet, ring: inRing, serial: serialSet } };
    return t.crew.counts;
  }

  /**
   * What the odds model reads, as the token stood five minutes in (or now, for a younger one): the same numbers the
   * model was fitted on. Socials and the funder come from outside the tape. pump.fun only: null elsewhere.
   */
  oddsInputs(mint: string, outside: { social: boolean; funderExchange: boolean; funderMany: boolean }, now = Date.now()): { inputs: OddsInputs; at: "5min" | "early"; peak: { sol: number; afterMin: number } | null; ageMin: number } | null {
    const t = this.tokens.get(mint);
    if (!t || t.quote || t.venue || t.adopted) return null;
    const at = Math.min(now, t.createdAt + 5 * 60_000);
    const supply = supplyOf(t);
    const prior = (this.byCreator.get(t.creator) ?? []).map((m) => this.tokens.get(m)).filter((o): o is Tracked => !!o && o.mint !== mint && o.createdAt < at);
    const a5 = t.at5 && t.at5.at !== undefined && t.at5.at - t.createdAt < AT5_LATEST ? t.at5 : null;
    const young = now - t.createdAt < 5 * 60_000;
    const live = young ? this.early(t) : null;
    let b1 = 0;
    let b5 = 0;
    for (const b of t.buyers.values()) {
      if (b.at === undefined) continue;
      if (b.at <= t.createdAt + 60_000) b1++;
      if (b.at <= at) b5++;
    }
    const crew = young ? this.crewOf(t, now) : null;
    // What the odds are about, once it has happened: the highest cap after minute five.
    const ranAfter5 = (t.capPeak ?? 0) >= CURVE_ALIVE_SOL && (t.capPeakAt ?? 0) > t.createdAt + 5 * 60_000;
    return {
      at: young ? "early" : "5min",
      ageMin: Math.round((now - t.createdAt) / 60_000),
      peak: ranAfter5 ? { sol: Math.round(t.capPeak!), afterMin: Math.round((t.capPeakAt! - t.createdAt) / 60_000) } : null,
      inputs: {
        // A younger launch is still trading by definition: it is being checked while trades come in.
        still5: young || a5 !== null,
        dumped5: t.dumped && t.dumpedAt !== null && t.dumpedAt <= at,
        devSold5: t.devFirstSellAt !== undefined && t.devFirstSellAt <= at,
        priorLaunches: prior.length,
        priorDumped: prior.filter((o) => o.dumped && o.dumpedAt !== null && o.dumpedAt <= at).length,
        priorGraduated: prior.filter((o) => o.graduated && o.createdAt < t.createdAt).length,
        launchShare: [...t.launchBuys.values()].reduce((a, b) => a + b, 0) / supply,
        devShare: t.devBought / supply,
        buyers1m: b1,
        buyers5: b5,
        insiders: young ? live!.earlyWallets >= 2 && live!.earlyHeld >= 0.25 : !!a5 && a5.earlyWallets >= 2 && a5.earlyHeld >= 0.25,
        wash: young ? live!.washShare : (a5?.washShare ?? 0),
        crew2: (young ? crew!.creatorCrew : (a5?.creatorCrew ?? 0)) >= 2,
        ring3: (young ? crew!.ringWallets : (a5?.ringWallets ?? 0)) >= 3,
        mayhem: !!t.mayhem,
        // SOL traded by minute five for the volume layer: live for a young launch, the snapshot after (none before 2 Dec).
        vol5: young ? t.solIn + t.solOut : (a5?.vol ?? null),
        ...outside,
      },
    };
  }

  /**
   * Where a pump.fun launch stands now, from its own minute candles, for the odds' curve layer (odds.ts fromHere):
   * read as the Lab's CoinGecko candles were in the fit, from minutes closed by now only. Null without candles.
   */
  curveNow(mint: string, now = Date.now()): CurveNow | null {
    const t = this.tokens.get(mint);
    if (!t || t.quote || t.venue || t.adopted || !t.bars?.length) return null;
    const b = t.bars;
    const nowS = now / 1000;
    const bornS = t.createdAt / 1000;
    let close = 0;
    let high = 0;
    let lastEnd = 0;
    let traded = 0;
    let recent = 0;
    let cap5: number | null = null;
    for (let i = 0; i < b.length; i += 6) {
      const m = b[i]!;
      if (m + 60 > nowS) break;
      close = b[i + 4]!;
      high = Math.max(high, b[i + 2]!);
      lastEnd = m + 60;
      traded++;
      if (m + 60 > nowS - 300) recent++;
      if (m + 60 <= bornS + 5 * 60) cap5 = close;
    }
    if (!traded) return null;
    const a5 = t.at5?.curve;
    return { minute: (now - t.createdAt) / 60_000, capSol: close, cap5Sol: a5 != null ? (30 + a5) ** 2 / 32.19 : (cap5 ?? close), highSol: high, quietMin: (nowS - lastEnd) / 60, minutesTraded: traded, recent5: recent };
  }

  /** Every first-second wallet of a token: what it took, what it still holds, how often it snipes and whose launches. */
  earlyOf(mint: string, now = Date.now()) {
    const t = this.tokens.get(mint);
    if (!t) return null;
    this.crewOf(t, now);
    const m = t.crew!.members;
    const supply = supplyOf(t);
    const r = (n: number) => Math.round(n * 10_000) / 10_000;
    return this.earlyWalletsOf(t)
      .map((wallet) => {
        const b = t.buyers.get(wallet)!;
        const tok = b.tok ?? 0;
        const sold = Math.min(tok, b.sold ?? 0);
        // A launch read that stopped short of the latest trades: what they held at its end, not a guess past the gap.
        const at = t.launchRead?.at;
        return {
          wallet,
          bought: r(tookOf(b, supply) / supply),
          held: r(Math.min(at ? (at.held[wallet] ?? 0) : tok - sold, supply) / supply),
          afterSec: Math.max(0, Math.round(((b.at ?? t.createdAt) - t.createdAt) / 1000)),
          exitSec: b.exitAt !== undefined && b.at !== undefined ? Math.max(0, Math.round((b.exitAt - b.at) / 1000)) : null,
          bundle: t.launchBuys.has(wallet),
          snipes48h: (this.earlyBy.get(wallet) ?? []).length,
          crew: m.crew.has(wallet),
          ring: m.ring.has(wallet),
          serial: m.serial.has(wallet),
        };
      })
      .sort((a, b) => b.bought - a.bought)
      .slice(0, 30);
  }

  /** The newest launches with a metadata address, newest first, for the socials reader. */
  withMetadata(limit: number): Array<{ mint: string; uri: string }> {
    const out: Array<{ mint: string; uri: string }> = [];
    for (const mint of this.recent) {
      const t = this.tokens.get(mint);
      if (t?.uri) out.push({ mint, uri: t.uri });
      if (out.length >= limit) break;
    }
    return out;
  }

  /** Which launchpad a launch the tape keeps came from; pump.fun when the event named none. */
  venueOf(mint: string): Venue | "pump.fun" | undefined {
    const t = this.tokens.get(mint);
    return t ? (t.venue ?? "pump.fun") : undefined;
  }

  /** The devs of the newest launches, newest first, each once. */
  recentCreators(limit: number): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const mint of this.recent) {
      const c = this.tokens.get(mint)?.creator;
      if (c && !seen.has(c)) {
        seen.add(c);
        out.push(c);
        if (out.length >= limit) break;
      }
    }
    return out;
  }

  /** One launch's metadata address, when its create event carried one. */
  metadataOf(mint: string): string | undefined {
    return this.tokens.get(mint)?.uri;
  }

  /** What the socials registry needs about one token: who made it, and whether they sold within five minutes. */
  outline(mint: string) {
    const t = this.tokens.get(mint);
    if (!t) return null;
    const dumpedAfterMin = t.dumpedAt === null ? null : Math.max(0, Math.round((t.dumpedAt - t.createdAt) / 60_000));
    return { mint, symbol: t.symbol, creator: t.creator, createdAt: t.createdAt, dumpedAfterMin, fastDump: dumpedAfterMin !== null && dumpedAfterMin <= 5 };
  }

  /** The most SOL its pool held after graduation, as the tape saw it; null before it had a pool. */
  poolPeakOf(mint: string): number | null {
    return this.tokens.get(mint)?.poolPeak ?? null;
  }

  /** One wallet's first-second buys over two days, and how fast it sold out of them. */
  sniper(wallet: string, now = Date.now()) {
    const mints = (this.earlyBy.get(wallet) ?? []).filter((m) => this.tokens.has(m));
    if (!mints.length) return null;
    let soldOut = 0;
    const exits: number[] = [];
    const creators = new Map<string, number>();
    for (const m of mints) {
      const t = this.tokens.get(m)!;
      creators.set(t.creator, (creators.get(t.creator) ?? 0) + 1);
      const b = t.buyers.get(wallet);
      if (b && (b.tok ?? 0) > 0 && (b.sold ?? 0) >= (b.tok ?? 0) * 0.9) {
        soldOut += 1;
        if (b.exitAt !== undefined && b.at !== undefined) exits.push(Math.max(0, Math.round((b.exitAt - b.at) / 1000)));
      }
    }
    exits.sort((a, b) => a - b);
    const top = [...creators.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
    return {
      wallet,
      snipes48h: mints.length,
      soldOut,
      medianExitSec: exits.length ? exits[Math.floor(exits.length / 2)]! : null,
      // A wallet that snipes the same few creators again and again is theirs.
      topCreators: top.map(([creator, n]) => ({ creator, launches: n })),
      recent: mints.slice(-10).reverse().map((m) => ({ mint: m, symbol: this.tokens.get(m)!.symbol, createdAt: this.tokens.get(m)!.createdAt })),
      checkedAt: now,
    };
  }

  /**
   * The first seconds and the churn, from the first 100 buyers: who got in before anyone could see the token and
   * still holds it, and how much of the trading is wallets selling back what they just bought.
   */
  private early(t: Tracked): { earlyWallets: number; earlyShare: number; earlyHeld: number; washShare: number; bumps: number } {
    let earlyWallets = 0;
    let bought = 0;
    let held = 0;
    let churn = 0;
    for (const [wallet, b] of t.buyers) {
      if (wallet === t.creator) continue;
      const tok = b.tok ?? 0;
      const sold = Math.min(tok, b.sold ?? 0);
      if (b.at !== undefined && b.at - t.createdAt <= EARLY_MS) {
        earlyWallets += 1;
        bought += tookOf(b, supplyOf(t));
        held += tok - sold;
      }
      if ((b.trades ?? b.buys) >= 3 && tok > 0 && sold >= tok * 0.9) churn += b.sol + (b.out ?? 0);
    }
    const volume = t.solIn + t.solOut;
    const r = (n: number) => Math.round(n * 1000) / 1000;
    return { earlyWallets, earlyShare: r(Math.min(1, bought / supplyOf(t))), earlyHeld: r(Math.min(1, held / supplyOf(t))), washShare: volume > 0 ? r(Math.min(1, churn / volume)) : 0, bumps: t.bumps ?? 0 };
  }

  /** `light` leaves out the crew and ring counts, for scans over thousands of tokens. */
  /**
   * The early numbers as facts. After another launchpad's token graduates, its trading moves to a Raydium or Meteora
   * pool; when that pool was not seen opening (or trades against another token) the tape does not follow it, so what
   * the first wallets still hold is no longer known and is left out.
   */
  private earlyFacts(t: Tracked) {
    const e = this.early(t);
    // An adopted coin whose launch was not read: who was in first is not known, so it is left out rather than said 0.
    if (!this.launchKnown(t)) return { washShare: e.washShare, bumps: e.bumps };
    // Its launch read stopped short of the latest trades: holdings and churn as of the read's last trade.
    const at = t.launchRead?.at;
    if (at) Object.assign(e, { earlyHeld: at.earlyHeld, washShare: at.washShare });
    // Unless its pool after graduation is followed (a SOL pair): then its trades there are on the tape too.
    if (t.venue && t.graduated && !(t.gradPool && inSol(t))) {
      const { earlyHeld: _held, ...rest } = e;
      return rest;
    }
    return e;
  }

  /** Whether a token's first seconds are on the tape: seen live, read back from its launch, or reached by its read-back. */
  private launchKnown(t: Tracked): boolean {
    return !t.adopted || Boolean(t.launchRead) || (t.readFrom !== undefined && t.readFrom <= t.createdAt + EARLY_MS);
  }

  facts(mint: string, now = Date.now(), light = false): ChainFacts | null {
    const t = this.tokens.get(mint);
    if (!t) return null;
    const round = (n: number) => Math.round(n * 1000) / 1000;
    const lr = t.launchRead;
    const at = lr?.at;
    const bundleHeld = at ? at.bundleHeld : (t.bundleHeld ?? 0);
    const bundlePeak = at ? at.bundlePeak : (t.bundlePeak ?? 0);
    return {
      ageMin: Math.max(0, Math.round((now - t.createdAt) / 60_000)),
      ...(t.quote ? { quote: t.quote } : {}),
      ...(t.mayhem ? { mayhem: true } : {}),
      ...(t.venue ? { venue: t.venue } : {}),
      ...(t.platform ? { platform: t.platform } : {}),
      ...(t.adopted ? { adopted: true } : {}),
      ...(t.creatorPending ? { creatorPending: true } : {}),
      ...(t.adopted && !t.backfillOk ? { partial: true } : {}),
      ...(t.adopted && t.dex ? { dex: t.dex } : {}),
      // Minutes rounded up: a read that reached 20 seconds in is "the first minute", never "the first 0 min".
      ...(t.adopted ? { launch: lr ? { trades: lr.trades, minutes: Math.max(1, Math.ceil((lr.to - t.createdAt) / 60_000)), whole: lr.whole } : null } : {}),
      buys: t.buys,
      sells: t.sells,
      buyers: t.buyers.size + (t.moreBuyers?.size ?? 0),
      ...(t.buyers.size + (t.moreBuyers?.size ?? 0) >= BUYERS_MAX ? { buyersMore: true } : {}),
      solIn: round(t.solIn),
      solOut: round(t.solOut),
      curveSol: t.curveSol === null ? null : round(t.curveSol),
      creatorSold: t.devBought > 0 ? Math.min(1, round(t.devSold / t.devBought)) : null,
      ...(t.devSold > 0 && t.devBought > 0 ? { devSell: devSellOf(t) } : {}),
      creatorLaunches24h: (this.launchesBy.get(t.creator) ?? []).filter((x) => now - x < DAY_MS).length,
      graduated: t.graduated,
      top5Share:
        t.solIn > 0
          ? round(
              [...t.buyers.values()]
                .map((b) => b.sol)
                .sort((a, b) => b - a)
                .slice(0, 5)
                .reduce((a, b) => a + b, 0) / t.solIn,
            )
          : null,
      repeatBuyers: [...t.buyers.values()].filter((b) => b.buys >= 2).length,
      trades15m: t.trades15m,
      bundleWallets: t.createSlot === null ? null : t.launchBuys.size,
      bundleShare: t.createSlot === null ? null : round([...t.launchBuys.values()].reduce((a, b) => a + b, 0) / supplyOf(t)),
      bundleKept: (() => {
        const took = [...t.launchBuys.values()].reduce((a, b) => a + b, 0);
        if (t.createSlot === null || took <= 0) return null;
        const held = [...t.launchBuys.keys()].reduce((n, w) => {
          const b = t.buyers.get(w);
          return n + (b ? Math.max(0, (b.tok ?? 0) - (b.sold ?? 0)) : 0);
        }, 0);
        return round(Math.min(1, held / took));
      })(),
      bundlers: at ? at.bundlers : (t.bundlers?.size ?? 0),
      bundlersHeld: round(Math.min(1, bundleHeld / supplyOf(t))),
      bundlersPeak: round(Math.min(1, bundlePeak / supplyOf(t))),
      bundledSol: !inSol(t) ? null : round(at ? at.bundledSol : (t.bundledSol ?? 0)),
      // A pinned coin was read whole from its launch, bundles included; so was an adopted coin whose launch was read.
      // An adopted coin whose launch was not: from the oldest trade read back.
      bundlesSince: t.adopted ? (lr ? null : (t.readFrom ?? t.adoptedAt ?? null)) : t.createdAt >= this.bundleSince || this.pinned.has(t.mint) ? null : this.bundleSince,
      poolSol: t.poolSol === null ? null : round(t.poolSol),
      ammBuys: t.ammBuys,
      ammSells: t.ammSells,
      ammSolIn: round(t.ammSolIn),
      ammSolOut: round(t.ammSolOut),
      ...(t.drained ? { drained: true } : {}),
      ...(t.cfCurve !== undefined || t.cfPool !== undefined
        ? {
            creatorFees: {
              total: Math.round(((t.cfCurve ?? 0) + (t.cfPool ?? 0)) * 1e6) / 1e6,
              curve: Math.round((t.cfCurve ?? 0) * 1e6) / 1e6,
              pool: Math.round((t.cfPool ?? 0) * 1e6) / 1e6,
              ...(t.cfEst ? { estimated: true } : {}),
              ...(t.adopted && !lr?.whole ? { partial: true } : {}),
            },
          }
        : {}),
      ...this.earlyFacts(t),
      ...(light || !this.launchKnown(t) ? {} : { ...this.crewOf(t, now), crewHeld: this.crewHeldOf(t) }),
    };
  }

  /**
   * A creator wallet's last two days: how often it launches, how often it dumps, and how fast. Kept five seconds per
   * wallet: a feed build asks for it on every row, and a farm wallet with hundreds of launches made each ask a walk.
   */
  creator(wallet: string, now = Date.now()): CreatorRecord | null {
    const had = this.creatorKept.get(wallet);
    if (had && Math.abs(now - had.at) < CREATOR_KEEP_MS) return had.v;
    if (this.creatorKept.size > 5_000) this.creatorKept.clear();
    const v = this.creatorRead(wallet, now);
    this.creatorKept.set(wallet, { at: now, v });
    return v;
  }

  private readonly creatorKept = new Map<string, { at: number; v: CreatorRecord | null }>();

  private creatorRead(wallet: string, now: number): CreatorRecord | null {
    const tokens = (this.byCreator.get(wallet) ?? []).map((m) => this.tokens.get(m)).filter((t): t is Tracked => Boolean(t));
    if (!tokens.length) return null;
    const all = tokens.map((t) => ({ mint: t.mint, symbol: t.symbol, createdAt: t.createdAt, ...this.outcomeOf(t) }));
    const minutes = tokens.filter((t) => t.dumpedAt !== null).map((t) => Math.max(0, Math.round((t.dumpedAt! - t.createdAt) / 60_000))).sort((a, b) => a - b);
    return {
      wallet,
      launches24h: tokens.filter((t) => now - t.createdAt < DAY_MS).length,
      launches48h: tokens.length,
      dumped: minutes.length,
      medianDumpMin: minutes.length ? minutes[Math.floor(minutes.length / 2)]! : null,
      graduated: tokens.filter((t) => t.graduated).length,
      recent: all.slice(-12).reverse(),
      pattern: devPattern(all),
      repeats: repeatsOf(all),
      tempo: tempoOf(all, now),
      timeline: [...tokens].sort((a, b) => a.createdAt - b.createdAt).slice(-TIMELINE_MAX).map((t) => launchCode({ createdAt: t.createdAt, dumped: t.dumpedAt !== null, graduated: t.graduated }, now)),
    };
  }

  /** How a launch went for the people who bought it: how fast the dev sold, what they took, who was left holding. */
  private outcomeOf(t: Tracked) {
    return {
      dumpedAfterMin: t.dumpedAt === null ? null : Math.max(0, Math.round((t.dumpedAt - t.createdAt) / 60_000)),
      dumpedAfterSec: t.dumpedAt === null ? null : Math.max(0, Math.round((t.dumpedAt - t.createdAt) / 1000)),
      // In SOL only: a coin quoted in another token (LaunchLab, Meteora DBC) counts in that token, not SOL.
      devTookSol: inSol(t) && t.devIn !== undefined && t.devOut !== undefined && t.devOut > 0 ? Math.round((t.devOut - t.devIn) * 100) / 100 : null,
      leftHolding: t.heldAtDump ?? null,
      alive: this.aliveNow(t),
      graduated: t.graduated,
      ...capsOf(t, this.unit),
    };
  }

  /** A token still alive now: a graduated pool holding enough SOL, or a curve near graduation. */
  private aliveNow(t: Tracked): boolean {
    if (t.graduated) return t.poolSol !== null && t.poolSol >= POOL_ALIVE_SOL;
    const real = t.curveSol ?? (t.buys === 0 ? 0 : null);
    return real !== null && curveCapOf(real) >= CURVE_ALIVE_SOL;
  }

  /**
   * A dev's track record of building, not dumping: how many of its launches grew and are still alive, how many
   * graduated, how many it dumped. A builder has at least one launch that grew and still lives, and dumps few.
   */
  builderScore(wallet: string, now = Date.now()) {
    const tokens = (this.byCreator.get(wallet) ?? []).map((m) => this.tokens.get(m)).filter((t): t is Tracked => Boolean(t));
    if (!tokens.length) return null;
    const grew = tokens.filter((t) => this.aliveNow(t) && t.dumpedAt === null).length;
    const graduated = tokens.filter((t) => t.graduated).length;
    const aliveGraduated = tokens.filter((t) => t.graduated && t.poolSol !== null && t.poolSol >= POOL_ALIVE_SOL).length;
    const dumped = tokens.filter((t) => t.dumpedAt !== null).length;
    return { launches: tokens.length, grew, graduated, aliveGraduated, dumped, isBuilder: grew >= 1 && dumped / tokens.length < 0.5 };
  }

  /**
   * The other side of the wall of rugs: dev wallets whose launches actually grew and stayed alive, and who did not
   * dump them. Ranked by how many of their launches are still alive, the proven hands first.
   */
  builders(limit = 20, now = Date.now()) {
    const out: Array<{ wallet: string; launches48h: number; grew: number; graduated: number; dumped: number; recent: Array<{ mint: string; symbol: string; createdAt: number; alive: boolean; graduated: boolean }> }> = [];
    for (const wallet of this.byCreator.keys()) {
      const sc = this.builderScore(wallet, now);
      if (!sc || !sc.isBuilder) continue;
      const tokens = (this.byCreator.get(wallet) ?? []).map((m) => this.tokens.get(m)).filter((t): t is Tracked => Boolean(t));
      out.push({
        wallet,
        launches48h: sc.launches,
        grew: sc.grew,
        graduated: sc.graduated,
        dumped: sc.dumped,
        recent: tokens.slice(-6).reverse().map((t) => ({ mint: t.mint, symbol: t.symbol.slice(0, 16), createdAt: t.createdAt, alive: this.aliveNow(t), graduated: t.graduated })),
      });
    }
    out.sort((a, b) => b.grew - a.grew || b.graduated - a.graduated || a.dumped - b.dumped);
    return out.slice(0, limit);
  }

  /**
   * A dev's whole page: every launch of the last two days and how it went, and the wallets that keep buying them in
   * their first seconds. A wallet on most of one dev's launches, seconds after each one opens, is that dev's.
   */
  creatorProfile(wallet: string, now = Date.now()) {
    const record = this.creator(wallet, now);
    if (!record) return null;
    const tokens = (this.byCreator.get(wallet) ?? []).map((m) => this.tokens.get(m)).filter((t): t is Tracked => Boolean(t));
    const snipes = new Map<string, number>();
    for (const t of tokens) for (const w of this.earlyWalletsOf(t)) snipes.set(w, (snipes.get(w) ?? 0) + 1);
    const launches = tokens
      .slice()
      .reverse()
      .slice(0, 40)
      .map((t) => ({
        mint: t.mint,
        symbol: t.symbol,
        createdAt: t.createdAt,
        venue: t.platform ?? t.venue ?? "pump.fun",
        buyers: t.buyers.size + (t.moreBuyers?.size ?? 0),
        early: this.earlyWalletsOf(t).length,
        ...this.outcomeOf(t),
      }));
    return {
      ...record,
      builder: this.builderScore(wallet, now),
      launches,
      // Wallets in the first seconds of two or more of this dev's launches, the most regular first.
      regulars: [...snipes.entries()]
        .filter(([, n]) => n >= 2)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 12)
        .map(([w, n]) => ({ wallet: w, launches: n, snipes48h: (this.earlyBy.get(w) ?? []).length })),
    };
  }

  /**
   * The wall of rugs: creator wallets that dumped the most of their own launches in the last two days, worst first,
   * each with the transaction of its latest dump so anyone can check it.
   */
  ruggers(limit = 20, now = Date.now()) {
    const out: Array<CreatorRecord & { lastDump: PulseEvent | null }> = [];
    for (const wallet of this.byCreator.keys()) {
      const r = this.creator(wallet, now);
      if (!r || r.dumped < 3) continue;
      out.push({ ...r, lastDump: null });
    }
    out.sort((a, b) => b.dumped - a.dumped || b.launches48h - a.launches48h);
    const top = out.slice(0, limit);
    for (const r of top) {
      for (let i = this.moments.length - 1; i >= 0; i--) {
        const e = this.moments[i]!;
        if (e.kind === "dump" && e.creator === r.wallet) {
          r.lastDump = e;
          break;
        }
      }
      // A serial dev's latest dump can be older than the moments the node keeps: their newest dumped launch then.
      const d = r.recent.find((x) => x.dumpedAfterMin !== null);
      if (!r.lastDump && d) r.lastDump = { seq: 0, at: d.createdAt + d.dumpedAfterMin! * 60_000, kind: "dump", mint: d.mint, symbol: d.symbol.slice(0, 16), text: `dumped ${d.dumpedAfterMin} min after launch`, creator: r.wallet };
      r.recent = r.recent.slice(0, 5);
    }
    return top;
  }

  /**
   * The live feed's candidates, pump.fun only, as pump.fun's own board sorts them: new (the last ten minutes, newest
   * first), soon (still on the curve with a third or more of the way done, closest to graduating first) and migrated
   * (graduated in the last day, its pool not drained, newest first). The check decides which of them are shown.
   */
  feedCandidates(now = Date.now(), limit = 60): { fresh: string[]; soon: string[]; migrated: string[] } {
    const fresh: string[] = [];
    for (const mint of this.recent) {
      const t = this.tokens.get(mint);
      if (!t || t.venue || t.quote || t.adopted) continue;
      if (now - t.createdAt > 10 * 60_000) break;
      if (!t.graduated) fresh.push(mint);
      if (fresh.length >= limit * 2) break;
    }
    const soon: Array<[string, number]> = [];
    const migrated: Array<[string, number]> = [];
    // Walking every token held (125k on north) took a quarter of each build: the walk keeps, for ten seconds, the
    // coins that could be on the soon or migrated board (15 SOL in the curve or graduated); each build checks them exactly.
    if (!this.boardPool || now - this.boardPool.at > 10_000 || now < this.boardPool.at) {
      const mints: string[] = [];
      for (const t of this.tokens.values()) if (!t.venue && !t.quote && !t.adopted && now - t.createdAt <= DAY_MS && (t.graduated || (t.curveSol ?? 0) >= 15)) mints.push(t.mint);
      this.boardPool = { at: now, mints };
    }
    for (const mint of this.boardPool.mints) {
      const t = this.tokens.get(mint);
      if (!t) continue;
      // Adopted coins are read from the past in part: their counts and curve are not a board's (see adoptToken).
      if (t.venue || t.quote || t.adopted || now - t.createdAt > DAY_MS) continue;
      if (t.graduated) {
        // A pool with next to nothing left in it is not a board a trader wants to see, drained or not.
        // Twenty different wallets on the curve at least: a coin one wallet bought out in a single go graduated with
        // its whole supply in one hand, which is not what this board is for.
        if (t.pool && !t.drained && (t.poolSol ?? 0) >= 20 && t.buyers.size + (t.moreBuyers?.size ?? 0) >= 20 && tradedWithin(t, now, 2 * 3_600_000)) migrated.push([t.mint, t.createdAt]);
      } else if ((t.curveSol ?? 0) >= 30 && tradedWithin(t, now, 30 * 60_000)) soon.push([t.mint, t.curveSol ?? 0]);
    }
    return {
      fresh,
      soon: soon.sort((a, b) => b[1] - a[1]).slice(0, limit * 2).map(([m]) => m),
      migrated: migrated.sort((a, b) => b[1] - a[1]).slice(0, limit * 2).map(([m]) => m),
    };
  }

  /**
   * Fresh launches that pass the checks the tape can make: the creator has not sold, the wallet is not a serial
   * launcher, the buying is spread across many wallets and some came back for more. It says nothing about whether
   * a token is worth anything, only that the usual rug signs are absent so far. `wide` takes launches up to six
   * hours old and a smaller crowd; the default is the stricter list people see.
   */
  clean(limit = 20, now = Date.now(), wide = false): CleanLaunch[] {
    const out: CleanLaunch[] = [];
    for (const mint of this.recent) {
      if (out.length >= limit) break;
      const t = this.tokens.get(mint);
      if (!t || t.venue) continue;
      const age = (now - t.createdAt) / 60_000;
      if (age < (wide ? 15 : 10) || age > (wide ? 360 : 180)) continue;
      const f = this.facts(mint, now, true)!;
      if (f.creatorSold !== null && f.creatorSold > (wide ? 0.2 : 0.1)) continue;
      if (f.creatorLaunches24h > (wide ? 3 : 2)) continue;
      if (f.buyers < (wide ? 15 : 25) || f.repeatBuyers < (wide ? 2 : 3)) continue;
      if (f.top5Share === null || f.top5Share > 0.5) continue;
      if (f.buys <= f.sells) continue;
      // A few wallets taking the supply in the launch block, or a creator who dumps most of what they launch.
      if (f.bundleWallets !== null && f.bundleShare !== null && f.bundleWallets >= 3 && f.bundleShare >= 0.15) continue;
      // Bundles later in its life that took half the supply or more: the buyers are mostly one hand.
      if ((f.bundlersPeak ?? 0) >= 0.5) continue;
      const rec = this.creator(t.creator, now);
      if (rec && rec.dumped >= 3 && rec.dumped / Math.max(1, rec.launches48h) >= 0.5) continue;
      // The creator's own crew in the first seconds, or snipers still sitting on half the supply.
      if (this.crewOf(t, now).creatorCrew >= 2) continue;
      if ((f.earlyWallets ?? 0) >= 3 && (f.earlyHeld ?? 0) >= 0.5 && !f.mayhem) continue;
      out.push({ mint, symbol: t.symbol.slice(0, 16), name: t.name.slice(0, 40), ageMin: Math.round(age), buyers: f.buyers, ...(f.buyersMore ? { buyersMore: true } : {}), repeatBuyers: f.repeatBuyers, top5Share: f.top5Share, creatorSold: f.creatorSold, curveSol: f.curveSol, graduated: f.graduated });
    }
    return out;
  }

  /**
   * The creator check's own track record: for every SOL-paired launch 24 to 48 hours old, what the check would have
   * said five minutes after launch (from the creator's dumps and launches up to then, and the launch-block bundle),
   * against where the token stands now (its curve or its pool, the same lines the zoo grades by).
   */
  checkRecord(now = Date.now(), atMin = 5) {
    // between: read, but between the dead and alive lines (not dead, not a runner); unread: no curve or pool reading.
    // unknown stays as their sum for older clients.
    type Side = { n: number; dead: number; alive: number; unknown: number; between: number; unread: number };
    const side = (): Side => ({ n: 0, dead: 0, alive: 0, unknown: 0, between: 0, unread: 0 });
    const flagged = side();
    const clear = side();
    const why = { dumped: 0, serial: 0, bundle: 0 };
    // The newer signals, each on its own, as they stood five minutes in, for tokens still trading by then.
    const signals = { stillTrading: side(), insidersHold25: side(), churn30: side(), bumped3: side(), creatorCrew2: side(), ring3: side() };
    // Each creator's launches once, oldest first, as plain numbers: a serial creator's thousands were mapped and
    // filtered again for every one of them (4 s a build).
    const byCreator = new Map<string, Array<{ c: number; d: number }>>();
    for (const o of this.tokens.values()) {
      let list = byCreator.get(o.creator);
      if (!list) byCreator.set(o.creator, (list = []));
      list.push({ c: o.createdAt, d: o.dumped && o.dumpedAt !== null ? o.dumpedAt : Infinity });
    }
    for (const list of byCreator.values()) list.sort((a, b) => a.c - b.c);
    const firstAtOrAfter = (list: Array<{ c: number }>, x: number) => {
      let lo = 0;
      let hi = list.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (list[mid]!.c < x) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    };
    for (const t of this.tokens.values()) {
      const age = now - t.createdAt;
      // The record is pump.fun's: its dead and alive lines are pump.fun's curve and PumpSwap pool.
      if (age < DAY_MS || age > KEEP_MS || t.quote || t.venue) continue;
      const at = t.createdAt + atMin * 60_000;
      const dumpedEarly = t.dumped && t.dumpedAt !== null && t.dumpedAt <= at;
      // The creator's other launches before the reading (this one is among them: it opened before minute five).
      const list = byCreator.get(t.creator)!;
      const lo = firstAtOrAfter(list, at - KEEP_MS);
      const hi = firstAtOrAfter(list, at);
      let dumpedBefore = 0;
      for (let i = lo; i < hi; i++) if (list[i]!.d <= at) dumpedBefore++;
      if (dumpedEarly) dumpedBefore--;
      const beforeN = hi - lo - 1;
      const serial = dumpedBefore >= 3 && dumpedBefore / (beforeN + 1) >= 0.5;
      const bundle = t.createSlot !== null && t.launchBuys.size >= 3 && [...t.launchBuys.values()].reduce((a, b) => a + b, 0) / supplyOf(t) >= 0.15;
      let outcome: "dead" | "alive" | "between" | "unread" = "unread";
      if (t.graduated) {
        if (t.poolSol !== null) outcome = t.poolSol >= POOL_ALIVE_SOL ? "alive" : t.poolSol < POOL_DEAD_SOL ? "dead" : "between";
      } else {
        const real = t.curveSol ?? (t.buys === 0 ? 0 : null);
        if (real !== null) {
          const cap = curveCapOf(real);
          outcome = cap >= CURVE_ALIVE_SOL ? "alive" : cap < CURVE_DEAD_SOL ? "dead" : "between";
        }
      }
      const count = (x: Side) => {
        x.n += 1;
        x[outcome] += 1;
        if (outcome === "between" || outcome === "unread") x.unknown += 1;
      };
      // A launch bundle stopped being an avoid reason on 2026-10-28 (bundled launches ran more often, not less).
      const s = dumpedEarly || serial ? flagged : clear;
      count(s);
      // Readings taken late (before this rule, a first trade a day in counted as "five minutes in") are not used.
      if (t.at5 && t.at5.at !== undefined && t.at5.at - t.createdAt < AT5_LATEST) {
        const add = count;
        add(signals.stillTrading);
        if (t.at5.earlyWallets >= 2 && t.at5.earlyHeld >= 0.25) add(signals.insidersHold25);
        if (t.at5.washShare >= 0.3) add(signals.churn30);
        if (t.at5.bumps >= 3) add(signals.bumped3);
        if ((t.at5.creatorCrew ?? 0) >= 2) add(signals.creatorCrew2);
        if ((t.at5.ringWallets ?? 0) >= 3) add(signals.ring3);
      }
      if (dumpedEarly) why.dumped += 1;
      if (serial) why.serial += 1;
      if (bundle) why.bundle += 1;
    }
    return { window: "launched 24 to 48 hours ago", checkedAtMin: atMin, flaggedAvoid: flagged, notFlagged: clear, avoidBecause: why, signals, computedAt: now };
  }

  /** One token as the tape knows it, for questions about a single mint. */
  /**
   * Launches that reached five or twenty minutes old since the last call, each handed out once. A reading is taken
   * within two minutes of the mark or not at all: a late one would not say how the coin stood then.
   */
  dueMarks(now = Date.now()): Array<{ mint: string; min: MarkMin }> {
    const out: Array<{ mint: string; min: MarkMin }> = [];
    for (const mint of this.recent) {
      const t = this.tokens.get(mint);
      if (!t || t.venue || t.quote || t.adopted) continue;
      const age = now - t.createdAt;
      if (age > 22 * 60_000) break;
      // Bits 1 and 2 stay what they were (five and twenty minutes), so a coin marked before a deploy is not marked again.
      for (const [min, bit] of MARK_BITS) {
        // A reading late by more than 30 s says nothing of the first minutes; five and twenty keep their two minutes.
        const late = min <= 3 ? 30_000 : 2 * 60_000;
        if ((t.marked ?? 0) & bit || age < min * 60_000 || age >= min * 60_000 + late) continue;
        t.marked = (t.marked ?? 0) | bit;
        out.push({ mint, min });
      }
    }
    return out;
  }

  /** The shape of a coin's curve buys so far: its largest single buy and the share of buys under 0.05 SOL. */
  buyShape(mint: string): { maxBuySol: number | null; tinyBuyShare: number | null } {
    const t = this.tokens.get(mint);
    if (!t || !inSol(t) || !t.buys) return { maxBuySol: null, tinyBuyShare: null };
    return { maxBuySol: Math.round((t.maxBuy ?? 0) * 1000) / 1000, tinyBuyShare: Math.round(((t.tinyBuys ?? 0) / t.buys) * 1000) / 1000 };
  }

  token(mint: string, now = Date.now()) {
    const t = this.tokens.get(mint);
    if (!t) return null;
    return {
      mint,
      symbol: t.symbol,
      name: t.name,
      creator: t.creator,
      createdAt: t.createdAt,
      facts: this.facts(mint, now)!,
      creatorRecord: this.creator(t.creator, now),
      // The biggest launch-block buyers, for anyone checking who funded them.
      bundle: [...t.launchBuys.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([wallet, tokens]) => ({ wallet, share: Math.round((tokens / supplyOf(t)) * 10_000) / 10_000 })),
    };
  }

  /** Whether the tape still tracks this mint: a map lookup, where token() builds the whole creator record. */
  has(mint: string): boolean {
    return this.tokens.has(mint);
  }

  /** When a mint on the tape was launched (its pool opened), without building its record. */
  createdAtOf(mint: string): number | null {
    return this.tokens.get(mint)?.createdAt ?? null;
  }

  /** Mints launched between `fromMs` and `toMs` ago, newest first, off the recent list: no walk over the whole tape. */
  launchedWithin(fromMs: number, toMs: number, now = Date.now()): Array<[string, number]> {
    const out: Array<[string, number]> = [];
    for (const mint of this.recent) {
      const born = this.tokens.get(mint)?.createdAt;
      if (born === undefined) continue;
      const age = now - born;
      // Launches land on the list in arrival order, not always in block-time order: a minute's slack before stopping.
      if (age > toMs + 60_000) break;
      if (age >= fromMs && age <= toMs) out.push([mint, born]);
    }
    return out;
  }

  /** Every mint the tape holds now, for walking it a slice at a time. */
  mints(): string[] {
    return [...this.tokens.keys()];
  }

  /**
   * What the long-memory store keeps of a token: its facts, first-second wallets and launch bundle as they stand now.
   * Crew sets worked out only for this are dropped again, so walking the whole tape does not grow it.
   */
  historyOf(mint: string, now = Date.now()) {
    const t = this.tokens.get(mint);
    if (!t) return null;
    const had = t.crew;
    const facts = this.facts(mint, now)!;
    const early = this.earlyOf(mint, now) ?? [];
    if (!had) t.crew = undefined;
    return {
      mint,
      symbol: t.symbol,
      name: t.name,
      creator: t.creator,
      venue: t.venue ?? null,
      createdAt: t.createdAt,
      graduated: t.graduated,
      drained: t.drained,
      dumpedAt: t.dumpedAt,
      devSoldPct: t.devBought > 0 ? Math.round(Math.min(1, t.devSold / t.devBought) * 100) : null,
      curveSol: t.curveSol,
      devTookSol: this.outcomeOf(t).devTookSol,
      leftHolding: t.heldAtDump ?? null,
      alive: this.aliveNow(t),
      caps: { capFirst: t.capFirst ?? null, capPeak: t.capPeak || null, capPeakAt: t.capPeakAt ?? null, capDump: t.capDump ?? null, capLow: t.capLow ?? null, capHigh: t.capHigh ?? null, devFirstSellAt: t.devFirstSellAt ?? null },
      facts,
      early,
      bundle: [...t.launchBuys.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([wallet, tokens]) => ({ wallet, share: Math.round((tokens / supplyOf(t)) * 10_000) / 10_000 })),
    };
  }

  /** The newest launches, as the sentinels expect them, each with its chain facts attached. */
  launches(limit: number, now = Date.now()) {
    // The night's judges are graded by pump.fun's curve lines, so they see pump.fun launches only.
    const pump = this.recent.filter((m) => !this.tokens.get(m)?.venue);
    return pump.slice(0, limit).flatMap((mint) => {
      const t = this.tokens.get(mint);
      if (!t) return [];
      return [
        {
          mint,
          name: t.name,
          symbol: t.symbol,
          createdAt: t.createdAt,
          creator: t.creator,
          marketCapUsd: null,
          complete: t.graduated,
          // The create event carries no socials; null means unknown, not "none".
          hasSocials: null,
          chain: this.facts(mint, now)!,
        },
      ];
    });
  }

  status(now = Date.now()) {
    return {
      live: this.live(now),
      connected: this.connected,
      lastEventAt: this.lastEventAt || null,
      tracked: this.tokens.size,
      seen: this.seen,
      perMinute: this.perMinute(now),
    };
  }
}

/** The one tape per node process, shared by the tools that read it. */
export const tape = new PumpTape();

/** Two days of minutes: the tape keeps a coin no longer than that. */
const BARS_MAX = 2_880;

/**
 * One priced trade into a coin's minute candles. Trades nearly always come in order; a read-back of older trades
 * finds its minute from the end and fills or inserts it, so history and live trades share one series.
 */
function barAdd(t: { bars?: number[] }, ts: number, cap: number, sol: number): void {
  const m = Math.floor(ts / 60_000) * 60;
  const b = (t.bars ??= []);
  let i = b.length - 6;
  while (i >= 0 && b[i]! > m) i -= 6;
  if (i >= 0 && b[i] === m) {
    if (cap > b[i + 2]!) b[i + 2] = cap;
    if (cap < b[i + 3]!) b[i + 3] = cap;
    // The close is the latest trade's: only a trade at or after the bar's last one moves it (the order holds within a minute).
    if (i === b.length - 6) b[i + 4] = cap;
    b[i + 5] = b[i + 5]! + sol;
    return;
  }
  // A new minute: it opens where the one before closed, so the candles join up.
  const prevClose = i >= 0 ? b[i + 4]! : cap;
  b.splice(i + 6, 0, m, prevClose, Math.max(prevClose, cap), Math.min(prevClose, cap), cap, sol);
  if (b.length > BARS_MAX * 6) b.splice(0, b.length - BARS_MAX * 6);
}

/**
 * A trade seen within the window, by the coin's last candle. A coin about to graduate trades every minute; one the
 * tape has not heard from in half an hour either died quietly or moved where the tape lost it (a graduation missed
 * while north restarted, 1 Dec: $24K shown on the board, $1.3K real), so its last cap is no longer news.
 */
function tradedWithin(t: { bars?: number[] }, now: number, ms: number): boolean {
  const b = t.bars;
  if (!b?.length) return false;
  return now - b[b.length - 6]! * 1000 <= ms;
}

