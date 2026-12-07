import type { Odds } from "./odds.ts";
import { reasonCodes } from "./reason-codes.ts";
import { printWarning, type PrintRecord } from "./fingerprint.ts";
import { operatorWarning, type OperatorRecord } from "./operators.ts";
import { ONCHAIN_TIES, operatorGraphWarning, type OperatorSummary, TIE_TEXT, type TieType } from "./opgraph.ts";
import { curveCapOf, CURVE_DEAD_SOL, POOL_DEAD_SOL } from "../agents/judgement.ts";
import type { HolderReport, TokenRights } from "./holders.ts";
import { handNote, handWarning, type HandReport } from "./hand.ts";
import type { LineageView } from "./lineage.ts";
import { deployerOf } from "./exchanges.ts";
import type { AccountRecord } from "./socials.ts";
import type { ChainFacts, CreatorRecord, RecentVolume } from "./pump.ts";

/**
 * A pre-trade check for agents: one fast, model-free verdict on a pump.fun token from what the tape saw on chain.
 * avoid and caution say why in plain words; pass means none of the checks fired, not that the token is good.
 */
export type CheckVerdict = "avoid" | "caution" | "pass" | "unknown";

export const CHECK_VERSION = 7;
/** A PumpSwap pool opens with about this much SOL when a pump.fun token graduates. */
export const GRAD_POOL_SOL = 85;
/** Dev gone, holders carry it: what a token must show before its dev's record stops being the reason to avoid it. */
export const DEV_GONE = { soldPct: 0.8, devHeld: 0.01, poolGrowth: 2, top10: 0.3, topWallet: 0.1, bundlersHeld: 0.2, ageMin: 120, crewBack: 0.05 } as const;
/** A dev who sells early but whose coins still run: enough priced launches, most past $20K. */
export const RUNNER_DEV = { minLaunches: 5, reached20k: 0.5 } as const;
/** Avoid reasons a runner dev's record may soften: their selling, their dump history, a bundle at launch. Nothing else. */
const SOFT_AVOID = [/^the creator sold \d+% of their own bag$/, /^this creator dumped \d+ of their \d+ launches/, /wallets bought \d+% of the supply in the launch block/];
const usdShort = (n: number) => (n >= 1e6 ? `$${(n / 1e6).toFixed(1)}M` : `$${Math.round(n / 1e3)}K`);
export const runnerReason = (p: NonNullable<CreatorRecord["pattern"]>) =>
  `this dev sells early, yet ${Math.round(p.reached20k! * 100)}% of their last ${p.launches} launches went past $20K${p.peakCapUsd ? ` (usual peak ${usdShort(p.peakCapUsd)})` : ""}: selling fast is their pattern, so the risk is getting out in time, not a rug`;
/** pump.fun mints a billion of every coin (Mayhem Mode two billion, left out: pump.fun's own bot works that supply). */
const PUMP_SUPPLY = 1_000_000_000;
/** What was burned since the mint: the billion less the supply left, for plain pump.fun coins only. */
export const burnedOf = (mint: string, f: { mayhem?: boolean; venue?: string } | null | undefined, h: { supply?: number }) =>
  mint.endsWith("pump") && !f?.mayhem && (f?.venue ?? "pump.fun") === "pump.fun" && h.supply !== undefined && h.supply > 0 && h.supply <= PUMP_SUPPLY
    ? { burnedPct: Math.round(((PUMP_SUPPLY - h.supply) / PUMP_SUPPLY) * 1000) / 10 }
    : {};
/**
 * A coin with a crowd in: the dev's selling, their dump record, a funder's other dumpers, late bundles and the dev's
 * own sniping wallets are how most launches with buyers look. On 7,655 pump.fun launches with 100+ buyers five minutes
 * in (13 to 20 Nov 2026) they were on 85% of coins and the coins lived about as often as the rest (1.5% vs 1.8%), so
 * past this many buyers they warn (caution) and no longer decide. What still traps a holder stays avoid.
 */
/**
 * An established coin: graduated days ago, its pool alive and at least what a pool opens with. Bundles and churn
 * read over its whole life are its market by then, not its launch: they become notes. What holds it now still counts.
 */
export const ESTABLISHED = { ageDays: 3, poolSol: GRAD_POOL_SOL } as const;
const establishedOf = (f: ChainFacts) => f.graduated && !f.drained && !f.quote && f.ageMin >= ESTABLISHED.ageDays * 1_440 && (f.poolSol ?? 0) >= ESTABLISHED.poolSol;
/** The artificial-volume label (TokenCheck facts.artificialVolume): the wash and bump cautions' own lines, as one label. */
export function artificialVolumeOf(f: ChainFacts): { pct: number | null; bumps: number } | null {
  if (f.mayhem) return null;
  const wash = f.washShare !== undefined && f.washShare >= ARTIFICIAL.wash && !establishedOf(f);
  const bumps = f.bumps !== undefined && f.bumps >= ARTIFICIAL.bumps;
  if (!wash && !bumps) return null;
  return { pct: f.washShare !== undefined && f.washShare >= ARTIFICIAL.wash ? pct(f.washShare) : null, bumps: f.bumps ?? 0 };
}
const ARTIFICIAL = { wash: 0.3, bumps: 3 };
/** Bundlers holding less than this share of the supply together have sold down: their bundle is a note, not a reason. */
export const BUNDLE_SOLD_DOWN = 0.1;
export const CROWD = { buyers: 30 } as const;
const CROWD_SOFT = [
  /^the creator sold \d+% of their own bag$/,
  /^this creator dumped \d+ of their \d+ launches/,
  /^the wallet that funded this creator also funded \d+ other launchers?; they dumped \d+ of their/,
  /wallets bought it in bundles \(four or more in one block\)/,
  /keep sniping this creator's other launches/,
];
export const crowdNote = (buyers: number) =>
  `${buyers} wallets have bought in: with a crowd like that, a dev selling, a dump record, bundles and the dev's own snipers are how most launches look, so here they are warnings, not the verdict`;
/** Odds this many times the average launch's make an avoid say the coin may still run. */
export const ODDS_RUN_NOTE = 4;
/** An avoid whose odds are well above average: the people around it do rug things, yet launches like it ran. */
export const oddsRunNote = (verdict: CheckVerdict, vsAverage: number | null | undefined) =>
  verdict === "avoid" && (vsAverage ?? 0) >= ODDS_RUN_NOTE ? `launches like this one ran ${Math.round(vsAverage!)}x more often than the average launch: the people around it do rug things, yet it may still run, so the risk is getting out in time` : null;
export const DEV_GONE_REASON = "the dev who launched it dumps their launches and already sold their bag down to under 1%; it runs on its holders now, so the risk is the market, not the dev";
/** Under this age a token has had no time to show anything but its creator's history: the check says so. */
export const EARLY_MIN = 10;

/** The verdict as a number, 0..100, from the weight of every reason that stood: the same bands as the verdict. */
export type RiskScore = number | null;

export interface TokenCheck {
  version: number;
  mint: string;
  /** Which chain the address was read on: a 0x address is BNB Chain or Base, and the shape alone cannot say. */
  chain: Chain;
  symbol: string | null;
  verdict: CheckVerdict;
  /**
   * Risk 0..100. pass sits at 0..24, caution at 25..59, avoid at 60..100: inside a band the reasons' weights decide.
   * null when the tape never saw the token. A number to sort and colour by; the reasons stay the answer.
   */
  score: RiskScore;
  /** true on pass; null when the tape never saw the token, so the caller decides with its other tools. */
  proceed: boolean | null;
  /** Why the verdict, in plain words: every avoid reason first, then every caution reason. */
  reasons: string[];
  /** A stable code per reason, same order (reason-codes.ts): what a bot branches on. Since version 7. */
  codes: string[];
  /** Worth knowing, never a reason to refuse: "too early to tell", "holders not checked". */
  notes: string[];
  /** A coin read from the chain whose earlier trades could not be read yet: its counts are not the whole story. */
  partial?: boolean;
  /**
   * Reads still running that can change the verdict: "launch" while an adopted coin's launch is read back from the
   * chain. A client says the verdict is still being read (not "no red flags") and asks again in a little while.
   */
  pending?: Array<"launch">;
  /**
   * pump.fun launches only: the odds the first five minutes give, fitted on what launches like it went on to do. The
   * run odds rank launches far better than the verdict does; the verdict says who is behind it.
   */
  odds?: (Odds & { solUsd?: number }) | null;
  /** The launch transaction's tool print and what the other launches made with it did; pump.fun, LaunchLab, Meteora. */
  /** Wallets that signed a transaction with the dev, and what they launched and dumped in two days. Solana only. */
  operator?: { wallets: number; launches: number; settled: number; dumped: number } | null;
  /** The operator graph's group for the dev: launch wallets tied on chain across launches, with their record. */
  operatorGraph?: { id: string; creators: number; launches: number; dumped: number; accounts: string[]; ties: OperatorSummary["ties"] } | null;
  tool?: { key: string; launches: number; wallets: number; settled: number; dumped: number; common: boolean; shape?: { key: string; launches: number; wallets: number; settled: number; dumped: number; common: boolean } } | null;
  facts: {
    /**
     * An older coin's last day of trading, read once it is x-rayed (pump.ts recentVolumeOf): how much of it is wallets
     * that buy and sell back about as much. A label only: it never changes the verdict.
     */
    recentVolume?: RecentVolume | null;
    ageMin: number;
    buyers: number;
    /** Curve and pool together; `buyers` is the curve's only. */
    buys: number;
    sells: number;
    poolBuys?: number;
    poolSells?: number;
    creatorSoldPct: number | null;
    /** How the dev sold, seconds after launch: first sale and the sale that took them past half (ChainFacts.devSell). */
    devSell?: ChainFacts["devSell"];
    creatorLaunches24h: number;
    creatorDumped48h: number | null;
    creatorMedianDumpMin: number | null;
    bundleWallets: number | null;
    bundleSharePct: number | null;
    /** Wallets that bought in bundles of four or more in one block at any point of its life; what they hold now and held at most. */
    bundlers: number;
    bundlersHeldPct: number | null;
    bundlersPeakPct: number | null;
    bundledSol: number | null;
    /** Creator fees paid on this coin in SOL (curve + PumpSwap), from pump.fun's events; estimated: partly from volume; partial: adopted. */
    /**
     * unclaimed: SOL still waiting in pump.fun's creator vaults (curve and PumpSwap), read on an x-ray. The vaults are
     * per creator: the amount is across all of this creator's coins, not this coin's alone (perCreator says so).
     */
    creatorFees?: { total: number; curve: number; pool: number; estimated?: boolean; partial?: boolean; unclaimed?: { sol: number; curve: number; pool: number; perCreator: true } };
    /** Older than the bundle reader: bundles counted only from this time (ms). */
    bundlesSince: number | null;
    /** A coin read from the chain after launch: how much of its launch was read back (ChainFacts.launch); null when it was not. */
    launch?: ChainFacts["launch"];
    top5BuyingPct: number | null;
    graduated: boolean;
    /** The token it trades against when not SOL; then curveSol is null. */
    quote: string | null;
    mayhem: boolean;
    /** Where it was launched: pump.fun, Raydium LaunchLab, Meteora's bonding curve, or a Raydium pool. */
    venue: "pump.fun" | "launchlab" | "dbc" | "raydium" | "cpmm" | "damm" | "dlmm" | "fourmeme" | "flap" | "clanker";
    /** The platform on that launchpad when known, e.g. "stonk" (StonkFun on LaunchLab). */
    platform?: string;
    curveSol: number | null;
    poolSol: number | null;
    /** Wallets that bought in the first 5 seconds, and the share of the supply they still hold (curve trades). */
    earlyWallets: number | null;
    earlyHeldPct: number | null;
    /** At least this share of the trading is wallets selling back what they bought. */
    churnPct: number | null;
    /** Buy-and-sell in one transaction: bump bots. */
    bumps: number | null;
    /**
     * The label, Coinbase style: set when the volume is not holders. `pct` is the share of trading from wallets selling
     * back what they just bought (a floor), `bumps` the bump-bot transactions; the same lines that make a caution
     * (WEIGHT.wash, WEIGHT.bumps). Not set on mayhem coins or on a coin old enough that churn is how its market trades.
     */
    artificialVolume: { pct: number | null; bumps: number } | null;
    /** First-second wallets that keep sniping this creator's launches, that snipe together, that snipe everything. */
    creatorCrew: number | null;
    ringWallets: number | null;
    serialSnipers: number | null;
    /** What the creator's crew and ring wallets still hold, of the supply. */
    crewHeldPct: number | null;
    /** The dev sold everything and left; the coin graduated, its pool doubled and its holders are spread out: the risk is the market now. */
    devGone: boolean;
    /** A dev who sells early but whose coins mostly ran past $20K: their selling was softened to caution. */
    runnerDev: boolean;
  } | null;
  /** Who paid for the creator, and what else that wallet paid for. Absent when the node has no RPC. */
  funding?: { funder: string | null; funderIsHot: boolean; funderLabel?: string | null; funderService?: string | null; otherCreators: number; theirLaunches48h: number; theirDumps48h: number } | null;
  /** Only with ?holders=1: who can mint, freeze or move tokens, from the mint account. A right still held is a reason (see rightsWarnings). */
  rights?: TokenRights;
  /** Only with ?holders=1: how many of the biggest buyers had their funding followed, and the largest set paid from one wallet. */
  hand?: HandReport;
  /** Only with ?holders=1: who holds it right now, from Solana RPC. */
  holders?: { top10Pct: number; topWalletPct: number; creatorHoldsPct: number | null; programPct?: number; lockedPct?: number; devLockedPct?: number; burnedPct?: number } | null;
  /** How fresh the chain stream behind this answer is. */
  stream: { live: boolean; lastEventSecAgo: number | null };
  checkedAt: number;
  more: string;
}

const pct = (x: number | null | undefined) => (x === null || x === undefined ? null : Math.round(x * 100));

/**
 * What each reason weighs, 0..40: a creator dumping their own bag or their own crew in the first seconds weighs most;
 * thin trading weighs least. The score is the sum inside the verdict's band, so a verdict and its score never disagree.
 */
export const WEIGHT = {
  /** Launched the way a farm of dumping wallets launches: a caution, never more on its own. */
  toolPrint: 20,
  /** The dev co-signed with wallets that launched and dumped: near proof of one owner. */
  operator: 35,
  /** The dev is tied on chain (funder, transfers, snipers, private tool) to launch wallets that dump. */
  operatorGraph: 25,
  creatorSold: 40,
  creatorSelling: 15,
  dumper: 30,
  launchSpam: 25,
  launches: 10,
  funderRing: 25,
  launchBundle: 25,
  bundlersAvoid: 25,
  bundlersCaution: 15,
  socialsAvoid: 20,
  socialsCaution: 10,
  earlyAvoid: 20,
  earlyCaution: 10,
  crew: 30,
  ring: 15,
  serial: 10,
  poolDead: 30,
  curveDead: 30,
  top5: 8,
  noBuyers: 5,
  fewBuyers: 5,
  sellsOutnumber: 8,
  wash: 10,
  bumps: 5,
  topWalletAvoid: 30,
  topWalletCaution: 15,
  top10: 15,
  bagMoved: 15,
  crewBack: 35,
  devDumps: 30,
  devDumpsCaution: 15,
  /** Someone can still freeze, take, pause or lock up a holder's tokens: the holder may never get to sell. */
  rightsAvoid: 40,
  handAvoid: 30,
  handCaution: 15,
  mintable: 20,
  transferHook: 15,
  transferFee: 10,
} as const;

/** Issuers whose freeze and mint rights are the point of the token: regulated stablecoins. Said, not scored. */
export const ISSUED: Record<string, string> = {
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: "Circle",
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: "Tether",
  "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo": "Paxos",
};

/**
 * What the mint's rights let someone do to a holder. A launchpad coin gives every right up at launch, so any right
 * still held is a choice: freezing, taking, pausing or locking tokens up stops a holder from ever selling (avoid);
 * more supply, a program on every transfer or a fee on it costs them (caution).
 */
export function rightsWarnings(mint: string, r: TokenRights | null | undefined): Array<{ text: string; avoid: boolean; weight: number }> {
  if (!r || ISSUED[mint]) return [];
  const out: Array<{ text: string; avoid: boolean; weight: number }> = [];
  const no = (text: string) => out.push({ text, avoid: true, weight: WEIGHT.rightsAvoid });
  if (r.freezeAuthority) no("one wallet can still freeze any holder's tokens: a frozen wallet cannot sell");
  if (r.permanentDelegate) no("one wallet can move or burn any holder's tokens without asking: a permanent delegate");
  if (r.pauseAuthority) no("one wallet can pause every transfer of it: while paused nobody can sell");
  if (r.defaultFrozen) no("a new holder's tokens start frozen until the token's authority thaws them");
  if (r.nonTransferable) no("it cannot be transferred, so it cannot be sold");
  if (r.mintAuthority) out.push({ text: "the supply is not fixed: one wallet can still mint more", avoid: false, weight: WEIGHT.mintable });
  if (r.transferHook) out.push({ text: "a program of the creator's choosing runs on every transfer and can refuse a sell: a transfer hook", avoid: false, weight: WEIGHT.transferHook });
  if ((r.transferFeeBps ?? 0) >= 100) out.push({ text: `every transfer pays a ${+(r.transferFeeBps! / 100).toFixed(2)}% fee to the token's authority`, avoid: false, weight: WEIGHT.transferFee });
  return out;
}
const issuedNote = (mint: string, r: TokenRights | null | undefined) =>
  ISSUED[mint] && r && (r.freezeAuthority || r.mintAuthority || r.permanentDelegate) ? `${ISSUED[mint]} issues it and keeps the rights to mint and freeze it, as a stablecoin issuer does: said, not scored` : null;

/** Caution's band above its floor, and the weight that fills about two thirds of it. */
const CAUTION_SPAN = 34;
const CAUTION_K = 25;
/** The score for a verdict from its reasons' weights: avoid 60..100, caution 25..59, pass 0..24. */
export function scoreOf(verdict: CheckVerdict, weights: number[], opts: { early?: boolean } = {}): RiskScore {
  const raw = weights.reduce((n, w) => n + w, 0);
  if (verdict === "unknown") return null;
  if (verdict === "avoid") return Math.min(100, 60 + Math.round(Math.min(40, Math.max(0, raw - 25) * 0.5 + 10)));
  // Compressed smoothly into 25..59: more reasons still read higher, and no caution ever reaches avoid's band.
  if (verdict === "caution") return 25 + Math.min(34, Math.round(CAUTION_SPAN * (1 - Math.exp(-Math.max(0, raw) / CAUTION_K))));
  return opts.early ? 10 : 0;
}

export type Chain = "solana" | "bsc" | "base";
/**
 * Which chain an address belongs to. Base58 is Solana. 0x and forty hex digits is an EVM address, BNB Chain or Base:
 * the shape cannot tell them apart, so the caller says which when it knows (the tape that has the token, the venue the
 * long memory kept, a `?chain=` on the request); BNB Chain otherwise, the first EVM chain the zoo read.
 */
export const chainOf = (address: string, evm: "bsc" | "base" = "bsc"): Chain => (/^0x[0-9a-fA-F]{40}$/.test(address) ? evm : "solana");
export const isEvm = (address: string): boolean => /^0x[0-9a-fA-F]{40}$/.test(address);
export const CHAIN_NAME: Record<Chain, string> = { solana: "Solana", bsc: "BNB Chain", base: "Base" };
const NO_RECORD: Record<Chain, string> = {
  solana: "not a launch from pump.fun, Raydium LaunchLab or Meteora in the last two days, so there is no chain record to check",
  bsc: "not a launch from four.meme or Flap in the last two days, so there is no chain record to check",
  base: "not a Clanker launch on Base in the last two days, so there is no chain record to check",
};

export interface CheckInput {
  symbol: string;
  facts: ChainFacts;
  creatorRecord: CreatorRecord | null;
}

const brief = (r: PrintRecord) => ({ key: r.key, launches: r.launches, wallets: r.wallets, settled: r.settled, dumped: r.dumped, common: r.common });

/** Raydium pools have no curve: curve wording and curve lines never apply to them. */
const POOL_VENUE = (v: string | undefined) => v === "raydium" || v === "cpmm" || v === "damm" || v === "dlmm";
/**
 * Dev selling, read on 23,184 pump.fun coins (Nov 2026). What stays avoid: half or more sold within five minutes with
 * under a fifth left. A dev who took back about what they put in and still holds, sold at a loss, bought back, or
 * only trimmed under a tenth ran as often as a dev who never sold. Selling after five minutes is a caution; after
 * thirty, or once the cap had tripled from launch, coins ran several times the base rate, so it is only a note.
 */
export const DEV_SELL = { trimMin: 0.1, mainSold: 0.5, tookBackX: 1.2, holdKeep: 0.2, lossX: 0.9, earlySec: 300, lateSec: 1800, lateRunX: 3 } as const;

const afterText = (sec: number) =>
  sec < 60 ? "in the first minute" : sec < 7200 ? `after ${Math.round(sec / 60)} minute${Math.round(sec / 60) === 1 ? "" : "s"}` : `after ${Math.round(sec / 3600)} hours`;

/** Where the dev's selling lands (avoid, caution or nothing) and one plain line saying how they sold. */
export function devSellRead(f: Pick<ChainFacts, "creatorSold" | "devSell">): { level: "avoid" | "caution" | null; line: string | null } {
  const sold = f.creatorSold;
  if (sold === null || sold < DEV_SELL.trimMin) return { level: null, line: null };
  const d = f.devSell;
  // Read before the sell shape was kept: as before, by the share sold alone.
  if (!d) return { level: sold >= DEV_SELL.mainSold ? "avoid" : "caution", line: null };
  const p = pct(Math.min(1, sold))!;
  const held = d.held ?? Math.max(0, 1 - sold);
  const paid = d.solIn !== null && d.solIn > 0 && d.solOut !== null ? d.solIn : null;
  // A loss is on the price: what the sold part brought against what that part cost.
  if (paid !== null && d.solOut! < DEV_SELL.lossX * paid * Math.min(1, sold)) return { level: null, line: "the dev sold at a loss" };
  if (d.rebuy) return { level: null, line: "the dev bought back after selling" };
  if (paid !== null && d.solOut! <= DEV_SELL.tookBackX * paid && held >= DEV_SELL.holdKeep) {
    const back = d.solOut! / paid;
    return { level: null, line: back >= DEV_SELL.lossX ? `the dev took back what they put in and still holds ${pct(held)}%` : `the dev took back ${pct(back)}% of what they put in and still holds ${pct(held)}%` };
  }
  const main = sold >= DEV_SELL.mainSold;
  const at = (main ? d.mainSec : null) ?? d.firstSec;
  const line = at === null ? null : `the dev sold ${p}% ${afterText(at)}`;
  if (at !== null && (at > DEV_SELL.lateSec || (d.capX !== null && d.capX >= DEV_SELL.lateRunX))) return { level: null, line };
  if (at !== null && at > DEV_SELL.earlySec) return { level: "caution", line };
  return { level: main && held < DEV_SELL.holdKeep ? "avoid" : "caution", line };
}

/**
 * The on-chain tie between this dev and the devs behind an account's dumped launches: the same launch wallet, a
 * funder that paid both (not an exchange, a hot wallet or a launchpad), or the operator graph's group (on-chain ties
 * only; a group at the member cap is too broad to be one hand). Null when the account is all that links them.
 */
export function accountTie(dumpDevs: string[], creator: string | null, graph: OperatorSummary | null, lineage: LineageView | null): { devs: number; how: string } | null {
  if (!dumpDevs.length) return null;
  const tied = new Set<string>();
  const how = new Set<string>();
  if (creator && dumpDevs.includes(creator)) {
    tied.add(creator);
    how.add("the same dev wallet");
  }
  if (graph && !graph.tooBroad && graph.creators >= 2) {
    const kinds = (Object.keys(graph.ties) as TieType[]).filter((k) => ONCHAIN_TIES.has(k) && (graph.ties[k] ?? 0) > 0);
    const members = new Set(graph.members);
    const hit = dumpDevs.filter((d) => d !== creator && members.has(d));
    if (hit.length && kinds.length) {
      for (const d of hit) tied.add(d);
      for (const k of kinds.slice(0, 2)) how.add(TIE_TEXT[k]);
    }
  }
  if (lineage && lineage.funder && !lineage.funderIsHot && !lineage.funderService && !lineage.funderLabel) {
    const sib = new Set(lineage.siblings.map((s) => s.wallet));
    const hit = dumpDevs.filter((d) => d !== creator && sib.has(d));
    if (hit.length) {
      for (const d of hit) tied.add(d);
      how.add("same funder");
    }
  }
  return tied.size ? { devs: tied.size, how: [...how].join(" and ") } : null;
}

export const PARTIAL_NOTE = "trades before we watched could not be read yet";

export function checkToken(
  mint: string,
  found: CheckInput | null,
  opts: { now?: number; stream?: TokenCheck["stream"]; holders?: HolderReport | null; rights?: TokenRights | null; hand?: HandReport | null; lineage?: LineageView | null; socials?: AccountRecord[]; chain?: Chain; tool?: PrintRecord | null; toolShape?: PrintRecord | null; operator?: OperatorRecord | null; graph?: OperatorSummary | null } = {},
): TokenCheck {
  const now = opts.now ?? Date.now();
  const stream = opts.stream ?? { live: true, lastEventSecAgo: null };
  const chain = opts.chain ?? chainOf(mint);
  const base = { version: CHECK_VERSION, mint, chain, checkedAt: now, more: "https://zooaiagency.com/skill.md", stream };
  if (!found) {
    return {
      ...base,
      symbol: null,
      verdict: "unknown",
      score: null,
      proceed: null,
      reasons: [NO_RECORD[chain]],
    codes: reasonCodes([NO_RECORD[chain]]),
      notes: stream.live ? [] : ["the chain stream is down right now: a fresh launch may be missing for that reason"],
      facts: null,
    };
  }
  const f = found.facts;
  const c = found.creatorRecord;
  const avoid: string[] = [];
  const caution: string[] = [];
  const notes: string[] = [];
  const weight = new Map<string, number>();
  const flag = (list: string[], text: string, w: number) => {
    list.push(text);
    weight.set(text, w);
  };
  const early = f.ageMin < EARLY_MIN;

  // The creator selling their own bag is the pump.fun rug.
  // How they sold decides how much it weighs (see devSellRead); the plain line says which kind it was.
  const devRead = devSellRead(f);
  if (devRead.level === "avoid") flag(avoid, `the creator sold ${pct(Math.min(1, f.creatorSold ?? 0))}% of their own bag`, WEIGHT.creatorSold);
  else if (devRead.level === "caution") flag(caution, `the creator has sold ${pct(Math.min(1, f.creatorSold ?? 0))}% of their own bag`, WEIGHT.creatorSelling);
  if (devRead.line) notes.push(devRead.line);

  // A launchpad's own deployer wallet creates every coin on that platform: hundreds a day, none of them its own. Named
  // when known, else read from the shape: thirty or more launches a day, none dumped, some graduated.
  const deployer = deployerOf(c?.wallet) ?? (f.creatorLaunches24h >= 30 && c && c.dumped === 0 && c.graduated >= 2 ? "a launchpad" : null);
  // Their history, from every launch of theirs the tape saw in two days.
  if (deployer) {
    notes.push(`the creator wallet is ${deployer === "a launchpad" ? "a launchpad's deployer" : `${deployer}'s deployer`}: it creates every coin launched there (${f.creatorLaunches24h} in 24 hours), so its launch count is the platform's, not a dev's`);
  } else if (c && c.dumped >= 3 && c.dumped / Math.max(1, c.launches48h) >= 0.5) {
    const speed = c.medianDumpMin === null ? "" : `, usually ${c.medianDumpMin} min after launch`;
    flag(avoid, `this creator dumped ${c.dumped} of their ${c.launches48h} launches in 48 hours${speed}`, WEIGHT.dumper);
  } else if (f.creatorLaunches24h >= 30) {
    // Nobody building a coin launches thirty a day: it is a ticker farm, and a buyer is often the only buyer.
    flag(avoid, `this wallet launched ${f.creatorLaunches24h} tokens in 24 hours: launch spam, not a project`, WEIGHT.launchSpam);
  } else if (f.creatorLaunches24h >= 3) {
    flag(caution, `the creator launched ${f.creatorLaunches24h} tokens in the last 24 hours`, WEIGHT.launches);
  }

  // Who paid for the creator: a fresh wallet funded by the same hand as a row of ruggers is that rugger again.
  const lin = opts.lineage;
  if (lin && lin.funder && !lin.funderIsHot && lin.siblings.length) {
    const n = lin.siblings.length;
    const they = `the wallet that funded this creator also funded ${n} other launcher${n === 1 ? "" : "s"}`;
    if (lin.siblingDumped48h >= 3 && lin.siblingDumped48h / Math.max(1, lin.siblingLaunches48h) >= 0.5) {
      flag(avoid, `${they}; they dumped ${lin.siblingDumped48h} of their ${lin.siblingLaunches48h} launches in 48 hours`, WEIGHT.funderRing);
    } else notes.push(`${they} the zoo has traced`);
  } else if (opts.lineage === null) notes.push("who funded the creator is not traced yet: it is queued");

  // Wallets other than the creator buying in the launch block. On its own that is no red flag: launches bundled like
  // this ran four times as often as the rest (34,183 pump.fun launches, 2026-10-28). It is one once the bundle has sold
  // what it took to whoever bought after it.
  if (f.bundleWallets !== null && f.bundleShare !== null && f.bundleWallets >= 3 && f.bundleShare >= 0.15) {
    const said = `${f.bundleWallets} wallets bought ${pct(f.bundleShare)}% of the supply in the launch block`;
    if (f.bundleKept != null && f.bundleKept < 1 / 3) flag(caution, `${said} and have sold ${Math.round((1 - f.bundleKept) * 100)}% of it`, WEIGHT.launchBundle);
    else notes.push(f.bundleKept != null ? `${said}; they still hold ${pct(f.bundleKept)}% of it` : said);
  }

  // Bundles later in its life: blocks where four or more wallets bought at once, together holding much of the supply.
  // Buyers like that are one hand dressed as a crowd. Mayhem Mode's own bot trades in bursts, so it is left out there.
  // A bundle decides the verdict while it still holds the coin. Once it has sold down, it is the coin's past: a note.
  const established = establishedOf(f);
  if ((f.bundlers ?? 0) >= 10 && (f.bundlersPeak ?? 0) >= 0.3 && !f.mayhem && established && (f.bundlersHeld ?? 0) < 0.4) {
    notes.push(`${f.bundlers} wallets have bought it in bundles over its ${Math.floor(f.ageMin / 1_440)} days and held up to ${pct(f.bundlersPeak ?? 0)}% together, ${pct(f.bundlersHeld ?? 0)}% now; on a coin this old with a live pool, same-block buys are mostly its market, so they do not decide the verdict`);
  } else if ((f.bundlers ?? 0) >= 10 && (f.bundlersPeak ?? 0) >= 0.3 && !f.mayhem && (f.bundlersHeld ?? 0) < BUNDLE_SOLD_DOWN) {
    notes.push(`${f.bundlers} wallets bought it in bundles and held up to ${pct(f.bundlersPeak ?? 0)}% of the supply together; they have sold down to ${pct(f.bundlersHeld ?? 0)}%, so they no longer decide the verdict`);
  } else if ((f.bundlers ?? 0) >= 10 && (f.bundlersPeak ?? 0) >= 0.3 && !f.mayhem) {
    const said = `${f.bundlers} wallets bought it in bundles (four or more in one block) and held up to ${pct(f.bundlersPeak ?? 0)}% of the supply together; they still hold ${pct(f.bundlersHeld ?? 0)}%`;
    if ((f.bundlersHeld ?? 0) >= 0.4) flag(avoid, said, WEIGHT.bundlersAvoid);
    else flag(caution, said, WEIGHT.bundlersCaution);
  } else if ((f.bundlers ?? 0) >= 10 && (f.bundlersPeak ?? 0) > 0 && !f.mayhem) {
    notes.push(`${f.bundlers} wallets bought it in bundles and held up to ${pct(f.bundlersPeak ?? 0)}% of the supply together, under the 30% we flag; they still hold ${pct(f.bundlersHeld ?? 0)}%`);
  }

  // The account the token advertises, reused on other launches whose devs sold within minutes: the same hands.
  // Someone else's account in the metadata (a known trader on launches by many devs) says nothing about this dev:
  // said as a note, never counted. Counted only when it names this coin or few devs share it.
  for (const a of opts.socials ?? []) {
    const kind = a.social.kind === "telegram" ? "Telegram group" : a.social.kind === "x-community" ? "X community" : "X account";
    if (a.borrowed) {
      notes.push(`this ${kind} (${a.social.label}) appears on ${a.launches + 1} launches by ${a.devs} different devs; it is likely borrowed`);
      continue;
    }
    if (a.fastDumps < 2) continue;
    const said = `the ${kind} this token links to (${a.social.label}) is also on ${a.launches} other launch${a.launches === 1 ? "" : "es"} from the last ${(a.windowDays ?? 2) <= 2 ? "48 hours" : `${a.windowDays} days`}; their dev sold within 5 minutes on ${a.fastDumps}`;
    // One account plus an on-chain tie to the devs who dumped (same wallet, same funder, the operator graph) is one
    // operator. The account alone is never more than caution: anyone can paste anyone's link into the metadata.
    const tie = accountTie(a.dumpDevs ?? [], c?.wallet ?? null, opts.graph ?? null, opts.lineage ?? null);
    if (tie) {
      const text = `one operator: ${said}, and ${tie.devs} of those devs ${tie.devs === 1 ? "is" : "are"} tied to this dev on chain (${tie.how})`;
      if (a.fastDumps >= 3) flag(avoid, text, WEIGHT.socialsAvoid);
      else flag(caution, text, WEIGHT.socialsCaution);
    } else flag(caution, said, WEIGHT.socialsCaution);
  }

  // Wallets in before anyone could see the token, still sitting on a big share: they decide when it dies.
  if (f.earlyWallets !== undefined && f.earlyHeld !== undefined && f.earlyWallets >= 2) {
    const who = `${f.earlyWallets} wallets that bought in the first 5 seconds still hold ${pct(f.earlyHeld)}% of the supply`;
    // In Mayhem Mode pump.fun's own bot trades from the first second, so an early crowd may be partly that bot.
    if (f.earlyWallets >= 3 && f.earlyHeld >= 0.5 && !f.mayhem) flag(avoid, who, WEIGHT.earlyAvoid);
    else if (f.earlyHeld >= 0.25) flag(caution, who, WEIGHT.earlyCaution);
  }

  // Who those first-second wallets are, from every launch the tape saw them snipe in two days.
  // A launchpad's deployer "launches" every coin on the platform, so wallets that snipe many of them are platform-wide
  // snipers, not the creator's crew; the serial-sniper line below covers them.
  if ((f.creatorCrew ?? 0) >= 2 && !deployer) {
    flag(avoid, `${f.creatorCrew} of the wallets in the first 5 seconds keep sniping this creator's other launches: they are the creator's own wallets`, WEIGHT.crew);
  }
  if ((f.ringWallets ?? 0) >= 3) flag(caution, `${f.ringWallets} of the first-second wallets have sniped launches together before: one operator`, WEIGHT.ring);
  else if ((f.serialSnipers ?? 0) >= 3) flag(caution, `${f.serialSnipers} serial snipers got in first: wallets that buy launches in the first seconds to sell to whoever comes next`, WEIGHT.serial);

  if (f.graduated) {
    if (f.poolSol !== null && f.poolSol < POOL_DEAD_SOL) flag(avoid, `graduated, but the pool is down to ${f.poolSol.toFixed(2)} SOL`, WEIGHT.poolDead);
  } else if (f.ageMin >= 360 && !f.quote && !POOL_VENUE(f.venue) && !f.partial) {
    const real = f.curveSol ?? (f.buys === 0 ? 0 : null);
    if (real !== null && curveCapOf(real) < CURVE_DEAD_SOL) flag(avoid, `${Math.round(f.ageMin / 60)} hours old and the curve is back where it opened: nobody is holding it`, WEIGHT.curveDead);
  }

  if (f.mayhem) notes.push("launched in Mayhem Mode: two billion supply, and pump.fun's own bot trades it for the first 24 hours, so its volume is partly that bot");

  const partial = Boolean(f.partial);
  if (early || partial) {
    // Partial: a coin read from the chain whose earlier trades could not be read yet has no buyer counts to judge by.
    // Minutes in, a handful of buyers is normal; only the creator's own record can speak yet.
    // Said once the verdict is known: "no red flags yet" next to an avoid would contradict it.
  } else {
    // Buyers are counted on the curve. A coin that left it in seconds has a handful there and its whole market in the pool.
    const inPool = f.graduated && (f.ammBuys >= 10 || (f.poolSol ?? 0) >= 20);
    if (!inPool && f.top5Share !== null && f.top5Share > 0.5) flag(caution, `the top 5 buyers took ${pct(f.top5Share)}% of all buying`, WEIGHT.top5);
    // A coin read from the chain after launch only shows the trades read back, so no buys there is not "nobody bought".
    if (f.buyers === 0 && !f.adopted) flag(caution, "nobody has bought it", WEIGHT.noBuyers);
    else if (!inPool && f.buyers < 10) flag(caution, f.buyers === 1 ? "only 1 wallet has bought it" : `only ${f.buyers} wallets have bought it`, WEIGHT.fewBuyers);
    if (f.sells > f.buys * 2 && f.sells >= 10) flag(caution, `sells outnumber buys ${f.sells} to ${f.buys}`, WEIGHT.sellsOutnumber);
    if (f.washShare !== undefined && f.washShare >= ARTIFICIAL.wash && !f.mayhem && establishedOf(f)) notes.push(`about ${pct(f.washShare)}% of its trading over its life is wallets selling back what they just bought: on a coin this old that is how its market trades, not a launch being faked`);
    else if (f.washShare !== undefined && f.washShare >= ARTIFICIAL.wash && !f.mayhem) flag(caution, `at least ${pct(f.washShare)}% of the trading is wallets selling back what they just bought: volume, not holders`, WEIGHT.wash);
    if (f.bumps !== undefined && f.bumps >= ARTIFICIAL.bumps && !f.mayhem) flag(caution, `a bot bought and sold it in the same transaction ${f.bumps} times to keep it on the front page`, WEIGHT.bumps);
  }

  // Who holds it now catches what trades cannot: a creator who moved the bag to other wallets instead of selling.
  let holders: TokenCheck["holders"];
  if (opts.holders !== undefined) {
    const h = opts.holders;
    // Shares of the supply to one decimal: a coin where everyone sold back shows 0.3%, not a misleading 0%.
    const pct1 = (x: number | null) => (x === null ? null : Math.round(x * 1000) / 10);
    holders = h ? { top10Pct: pct1(h.top10Share)!, topWalletPct: pct1(h.topShare)!, creatorHoldsPct: pct1(h.creatorShare), programPct: pct1(h.programShare)!, ...(h.lockedShare !== undefined ? { lockedPct: pct1(h.lockedShare)! } : {}), ...(h.creatorLockedShare !== undefined ? { devLockedPct: pct1(h.creatorLockedShare)! } : {}), ...burnedOf(mint, f, h) } : null;
    if (!h) notes.push(`holders could not be read from ${CHAIN_NAME[chain]} right now`);
    else {
      // Half the supply in one wallet: whoever holds it decides when the price goes to zero.
      if (h.topShare >= 0.5) flag(avoid, `one wallet holds ${pct(h.topShare)}% of the supply`, WEIGHT.topWalletAvoid);
      else if (h.topShare >= 0.2) flag(caution, `one wallet holds ${pct(h.topShare)}% of the supply`, WEIGHT.topWalletCaution);
      else if (h.top10Share >= 0.5) flag(caution, `the 10 largest wallets hold ${pct(h.top10Share)}% of the supply`, WEIGHT.top10);
      const bought = f.creatorSold !== null;
      if (bought && (f.creatorSold ?? 0) < 0.5 && h.creatorShare !== null && h.creatorShare < 0.001) {
        // Moved into a locker is the opposite of moved to sell: the dev's bag waits there until the lock's date.
        if ((h.creatorLockedShare ?? 0) >= 0.005) notes.push(`the creator never sold: they locked ${pct1(h.creatorLockedShare!)}% of the supply in a token locker until its date`);
        else if ((h.lockedShare ?? 0) >= 0.005) notes.push(`the creator never sold: the bag left their wallet, and ${pct1(h.lockedShare!)}% of the supply is locked in a token locker until its date`);
        else flag(caution, `the creator no longer holds any of it, but never sold ${POOL_VENUE(f.venue) ? "in the pool" : "on the curve"}: the bag moved to other wallets`, WEIGHT.bagMoved);
      }
    }
  }

  // A new wallet tells nothing by itself; the way its launch was built can: a tool print whose other launches nearly all
  // dumped, shared by several wallets, is a farm swapping wallets, not a coincidence.
  const toolSaid = printWarning(opts.tool ?? null) ?? printWarning(opts.toolShape ?? null, true);
  if (toolSaid) flag(caution, toolSaid, WEIGHT.toolPrint);
  // Wallets that signed one transaction with the dev share its keys' owner: their launches are the dev's record too.
  const op = operatorWarning(opts.operator ?? null);
  if (op) flag(op.avoid ? avoid : caution, op.text, WEIGHT.operator);
  // Launch wallets tied on chain across launches: their record is this dev's. An account alone never ties them.
  const og = operatorGraphWarning(opts.graph ?? null, c?.wallet);
  if (og) flag(og.avoid ? avoid : caution, og.text, WEIGHT.operatorGraph);

  // One hand dressed as a crowd: the biggest buyers paid from one wallet, however far apart their buys were spaced.
  const hand = handWarning(opts.hand);
  if (hand) flag(hand.avoid ? avoid : caution, hand.text, hand.avoid ? WEIGHT.handAvoid : WEIGHT.handCaution);
  else {
    const said = handNote(opts.hand);
    if (said) notes.push(said);
  }

  // Dev gone, holders carry it: a serial dumper's coin they fully left, that graduated and grew on its own. Their record
  // still shows, but it no longer decides: whoever holds it now does. Only when the holders were read.
  const devGone = devGoneOf(f, opts.holders);
  if (devGone) {
    if ((f.crewHeld ?? 0) >= DEV_GONE.crewBack) {
      const said = `the dev sold to shake out the snipers and came back through their own wallets: wallets that snipe their launches hold ${pct(f.crewHeld)}% of the supply`;
      avoid.unshift(said);
      weight.set(said, WEIGHT.crewBack);
    } else {
      // Softened to caution: those reasons weigh half of what they did.
      for (const r of avoid) weight.set(r, Math.round((weight.get(r) ?? 0) / 2));
      caution.unshift(DEV_GONE_REASON, ...avoid.splice(0));
    }
  }
  // A runner dev: sells early or launches with a bundle, yet most of their coins still went past $20K. Their selling is
  // their pattern, not a rug, so only those reasons give way, to caution, never further.
  const pat = c?.pattern;
  const runner = !devGone && avoid.length > 0 && !!pat && pat.launches >= RUNNER_DEV.minLaunches && (pat.reached20k ?? 0) >= RUNNER_DEV.reached20k && avoid.every((r) => SOFT_AVOID.some((re) => re.test(r)));
  if (runner) {
    for (const r of avoid) weight.set(r, Math.round((weight.get(r) ?? 0) / 2));
    caution.unshift(runnerReason(pat!), ...avoid.splice(0));
  }
  // A crowd in: when every avoid reason is one most launches with buyers carry, they give way to caution, at half weight.
  const crowd = !devGone && !runner && avoid.length > 0 && f.buyers >= CROWD.buyers && avoid.every((r) => CROWD_SOFT.some((re) => re.test(r)));
  if (crowd) {
    for (const r of avoid) weight.set(r, Math.round((weight.get(r) ?? 0) / 2));
    caution.unshift(...avoid.splice(0));
    notes.push(crowdNote(f.buyers));
  }
  // The mint's rights after the softening: a dev gone or a runner dev's record says nothing about who can freeze it.
  const rights = opts.rights ?? opts.holders?.rights ?? null;
  for (const w of rightsWarnings(mint, rights)) flag(w.avoid ? avoid : caution, w.text, w.weight);
  const issued = issuedNote(mint, rights);
  if (issued) notes.push(issued);
  if (partial) notes.unshift(PARTIAL_NOTE);
  // A coin read from the chain whose launch read stopped short of its latest trades: those numbers are of that window.
  if (f.launch && !f.launch.whole) notes.push(`its launch was read back from the chain, the first ${f.launch.minutes} min (${f.launch.trades} trades): what the first-second wallets and the bundlers hold and the churn are as of minute ${f.launch.minutes}`);
  if (f.creatorPending) notes.unshift("dev is still being looked up: who launched it is not in this answer yet");
  // Nothing found and the trades not read: not a pass, just not known yet.
  const verdict: CheckVerdict = avoid.length ? "avoid" : caution.length ? "caution" : partial ? "unknown" : "pass";
  const score = scoreOf(verdict, [...avoid, ...caution].map((r) => weight.get(r) ?? 0), { early });
  if (early) {
    const age = Math.max(0, Math.round(f.ageMin));
    const when = age < 1 ? "just launched" : `only ${age} min old`;
    notes.unshift(verdict === "pass" ? `${when}: no red flags yet, so check again before adding` : `${when}: more can show up, check again before adding`);
  }
  if (verdict === "pass") notes.push("pass means no creator dump, large bundle, creator's crew, sniper hold, serial launcher or dead curve was seen on chain; it is not a call that the price goes up");
  if (!stream.live) notes.push("the chain stream is down right now: this answer may be stale");
  return {
    ...base,
    symbol: found.symbol,
    verdict,
    score,
    proceed: verdict === "pass",
    reasons: verdict === "unknown" ? [PARTIAL_NOTE] : [...avoid, ...caution],
    codes: reasonCodes(verdict === "unknown" ? [PARTIAL_NOTE] : [...avoid, ...caution]),
    notes,
    ...(partial ? { partial: true } : {}),
    ...(opts.operator ? { operator: { wallets: opts.operator.wallets, launches: opts.operator.launches, settled: opts.operator.settled, dumped: opts.operator.dumped } } : {}),
    ...(opts.graph ? { operatorGraph: { id: opts.graph.id, creators: opts.graph.creators, launches: opts.graph.launches, dumped: opts.graph.dumped, accounts: opts.graph.accounts, ties: opts.graph.ties } } : {}),
    ...(opts.tool ? { tool: { ...brief(opts.tool), ...(opts.toolShape ? { shape: brief(opts.toolShape) } : {}) } } : {}),
    facts: {
      ageMin: Math.round(f.ageMin),
      buyers: f.buyers,
      buys: f.buys + (f.ammBuys ?? 0),
      sells: f.sells + (f.ammSells ?? 0),
      poolBuys: f.ammBuys ?? 0,
      poolSells: f.ammSells ?? 0,
      ...(f.dex ? { dex: f.dex } : {}),
      creatorSoldPct: pct(f.creatorSold === null ? null : Math.min(1, f.creatorSold)),
      ...(f.devSell ? { devSell: f.devSell } : {}),
      creatorLaunches24h: f.creatorLaunches24h,
      creatorDumped48h: c ? c.dumped : null,
      creatorMedianDumpMin: c ? c.medianDumpMin : null,
      bundleWallets: f.bundleWallets,
      bundleSharePct: pct(f.bundleShare),
      bundlers: f.bundlers ?? 0,
      bundlersHeldPct: pct(f.bundlersHeld ?? null),
      bundlersPeakPct: pct(f.bundlersPeak ?? null),
      bundledSol: f.bundledSol ?? null,
      ...(f.creatorFees ? { creatorFees: f.creatorFees } : {}),
      bundlesSince: f.bundlesSince ?? null,
      ...(f.launch !== undefined ? { launch: f.launch } : {}),
      top5BuyingPct: pct(f.top5Share),
      graduated: f.graduated,
      quote: f.quote ?? null,
      mayhem: Boolean(f.mayhem),
      venue: f.venue ?? "pump.fun",
      ...(f.platform ? { platform: f.platform } : {}),
      curveSol: f.curveSol,
      poolSol: f.poolSol,
      earlyWallets: f.earlyWallets ?? null,
      earlyHeldPct: pct(f.earlyHeld),
      churnPct: pct(f.washShare),
      bumps: f.bumps ?? null,
      // Judged when the wash and bump cautions are: not in the first minutes, not on a partly read coin.
      artificialVolume: f.ageMin < EARLY_MIN || f.partial ? null : artificialVolumeOf(f),
      creatorCrew: f.creatorCrew ?? null,
      ringWallets: f.ringWallets ?? null,
      serialSnipers: f.serialSnipers ?? null,
      crewHeldPct: pct(f.crewHeld),
      devGone: devGone && (f.crewHeld ?? 0) < DEV_GONE.crewBack,
      runnerDev: runner,
    },
    ...(holders !== undefined ? { holders } : {}),
    ...(rights ? { rights } : {}),
    ...(opts.hand ? { hand: opts.hand } : {}),
    ...(lin !== undefined
      ? { funding: lin ? { funder: lin.funder, funderIsHot: lin.funderIsHot, funderLabel: lin.funderLabel ?? null, funderService: lin.funderService ?? null, otherCreators: lin.siblings.length, theirLaunches48h: lin.siblingLaunches48h, theirDumps48h: lin.siblingDumped48h } : null }
      : {}),
  };
}

/**
 * The dev has left and the holders carry it: the creator sold most of what they bought and holds under 1%, it graduated, its pool holds at least twice
 * what it opened with and never drained, it is two hours old, and the holders read now are spread out with the bundlers mostly gone.
 * Unknown holders never qualify.
 */
export function devGoneOf(f: ChainFacts, h: HolderReport | null | undefined): boolean {
  if (!h) return false;
  if (f.creatorSold === null || f.creatorSold < DEV_GONE.soldPct) return false;
  if (h.creatorShare !== null && h.creatorShare >= DEV_GONE.devHeld) return false;
  if (!f.graduated || f.quote || f.drained) return false;
  // What it opened with: the curve's last reading at graduation, never taken as less than a pool's usual 85 SOL.
  if (f.poolSol === null || f.poolSol < Math.max(GRAD_POOL_SOL, f.curveSol ?? 0) * DEV_GONE.poolGrowth) return false;
  if (h.top10Share >= DEV_GONE.top10 || h.topShare >= DEV_GONE.topWallet) return false;
  if ((f.bundlersHeld ?? 0) >= DEV_GONE.bundlersHeld) return false;
  if (f.earlyHeld !== undefined && f.earlyHeld >= 0.5) return false;
  return f.ageMin >= DEV_GONE.ageMin;
}

/** A sliding one-minute window per caller: cheap protection for a public endpoint agents may call in a loop. */
export class RateGate {
  private readonly hits = new Map<string, number[]>();
  private readonly perMinute: number;
  constructor(perMinute: number) {
    this.perMinute = perMinute;
  }
  /** Milliseconds to wait, 0 when the call may go ahead (and is counted). */
  take(key: string, now = Date.now()): number {
    const recent = (this.hits.get(key) ?? []).filter((t) => now - t < 60_000);
    if (recent.length >= this.perMinute) {
      this.hits.set(key, recent);
      return 60_000 - (now - recent[0]!);
    }
    recent.push(now);
    this.hits.set(key, recent);
    if (this.hits.size > 50_000) for (const [k, v] of this.hits) if (!v.some((t) => now - t < 60_000)) this.hits.delete(k);
    return 0;
  }
}

/**
 * A token the stream never saw (launched before its window): what happened at launch is not on record, so there is
 * no pass. What can still be read is who holds it now and the dev's record in the long memory; either can make it
 * avoid or caution, and when neither does the verdict stays unknown, said plainly.
 */
export function outsideCheck(
  mint: string,
  o: { symbol: string | null; createdAt: number; holders: HolderReport | null | undefined; rights?: TokenRights | null; dev: { launches: number; dumped: number } | null },
  opts: { now?: number; stream?: TokenCheck["stream"]; chain?: Chain } = {},
): TokenCheck {
  const now = opts.now ?? Date.now();
  const stream = opts.stream ?? { live: true, lastEventSecAgo: null };
  const chain = opts.chain ?? chainOf(mint);
  const avoid: string[] = [];
  const caution: string[] = [];
  const weights: number[] = [];
  const day = new Date(o.createdAt).toISOString().slice(0, 10);
  const notes = [`launched ${day}, before the stream's window: what happened at launch is not on record, only who holds it now and the dev's record`];
  const h = o.holders;
  const pct1 = (x: number | null) => (x === null ? null : Math.round(x * 1000) / 10);
  if (!h) notes.push(`holders could not be read from ${CHAIN_NAME[chain]} right now`);
  else if (h.topShare >= 0.5) (avoid.push(`one wallet holds ${pct(h.topShare)}% of the supply`), weights.push(WEIGHT.topWalletAvoid));
  else if (h.topShare >= 0.2) (caution.push(`one wallet holds ${pct(h.topShare)}% of the supply`), weights.push(WEIGHT.topWalletCaution));
  else if (h.top10Share >= 0.5) (caution.push(`the 10 largest wallets hold ${pct(h.top10Share)}% of the supply`), weights.push(WEIGHT.top10));
  const d = o.dev;
  if (d && d.launches >= 3 && d.dumped / d.launches >= 0.6) (avoid.push(`its dev dumped ${d.dumped} of ${d.launches} launches the zoo has kept`), weights.push(WEIGHT.devDumps));
  else if (d && d.dumped >= 2) (caution.push(`its dev dumped ${d.dumped} of ${d.launches} launches the zoo has kept`), weights.push(WEIGHT.devDumpsCaution));
  const rights = o.rights ?? h?.rights ?? null;
  for (const w of rightsWarnings(mint, rights)) ((w.avoid ? avoid : caution).push(w.text), weights.push(w.weight));
  const issued = issuedNote(mint, rights);
  if (issued) notes.push(issued);
  const verdict: CheckVerdict = avoid.length ? "avoid" : caution.length ? "caution" : "unknown";
  return {
    version: CHECK_VERSION,
    mint,
    chain,
    checkedAt: now,
    more: "https://zooaiagency.com/skill.md",
    stream,
    symbol: o.symbol,
    verdict,
    score: scoreOf(verdict, weights),
    proceed: verdict === "avoid" ? false : null,
    reasons: [...avoid, ...caution],
    codes: reasonCodes([...avoid, ...caution]),
    notes,
    facts: null,
    ...(rights ? { rights } : {}),
    ...(h !== undefined ? { holders: h ? { top10Pct: pct1(h.top10Share)!, topWalletPct: pct1(h.topShare)!, creatorHoldsPct: pct1(h.creatorShare), programPct: pct1(h.programShare)!, ...(h.lockedShare !== undefined ? { lockedPct: pct1(h.lockedShare)! } : {}), ...(h.creatorLockedShare !== undefined ? { devLockedPct: pct1(h.creatorLockedShare)! } : {}) } : null } : {}),
  };
}

/** What the node read about a pool opened straight on PumpSwap, as much of it as the verdict needs. */
export interface PoolFacts {
  symbol: string;
  solIn: number;
  taken: { sol: number; at: number } | null;
  sample: { n: number; passes: number };
  /** Pools this opener closed, this one left out. */
  otherTaken: number;
}

/**
 * The check for a token that trades in a pool opened straight on PumpSwap: no launch on record, so the verdict rests
 * on what the pool's own transactions show. It can say avoid or caution; it never says pass.
 */
export function poolCheck(mint: string, p: PoolFacts, opts: { now?: number; stream?: TokenCheck["stream"]; chain?: Chain } = {}): TokenCheck {
  const avoid: string[] = [];
  const caution: string[] = [];
  const weights: number[] = [];
  const sol = (n: number) => (n >= 100 ? Math.round(n) : Math.round(n * 10) / 10);
  if (p.taken) (avoid.push(`the wallet that opened this pool took the liquidity back: ${sol(p.taken.sol)} SOL out after ${sol(p.solIn)} SOL in`), weights.push(60));
  if (p.otherTaken > 0) (avoid.push(`the wallet that opened this pool opened and emptied ${p.otherTaken} other ${p.otherTaken === 1 ? "pool" : "pools"} in the last three days`), weights.push(50));
  const share = p.sample.n >= 20 ? p.sample.passes / p.sample.n : 0;
  const passed = `${p.sample.passes} of ${p.sample.n} trades drawn at random passed one bag between two wallets through the pool, so most of the volume shown is not buying`;
  if (share >= 0.5) (avoid.push(passed), weights.push(40));
  else if (share >= 0.2) (caution.push(passed.replace(", so most of the volume shown is not buying", "")), weights.push(20));
  const verdict: CheckVerdict = avoid.length ? "avoid" : caution.length ? "caution" : "unknown";
  return {
    version: CHECK_VERSION,
    mint,
    chain: opts.chain ?? "solana",
    checkedAt: opts.now ?? Date.now(),
    more: "https://zooaiagency.com/skill.md",
    stream: opts.stream ?? { live: true, lastEventSecAgo: null },
    symbol: p.symbol || null,
    verdict,
    score: scoreOf(verdict, weights),
    proceed: verdict === "avoid" ? false : null,
    reasons: [...avoid, ...caution],
    codes: reasonCodes([...avoid, ...caution]),
    notes: ["its pool was opened straight on PumpSwap, outside the launchpads the stream reads: this is what the pool's own transactions show, with no launch on record"],
    facts: null,
  };
}
