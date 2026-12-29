import { isOnCurve } from "./curve.ts";
import { quoteOfPool, solPerQuote } from "./quotes.ts";
import { rpc as historyRpc } from "./funders.ts";
import { fromBase58 } from "./pump.ts";
/**
 * Eyes for tokens the stream did not see launch: anything already graduated to PumpSwap, or older than the tape.
 * From an RPC it reads the largest holders, sets aside accounts owned by programs (the liquidity pool, a lock),
 * and tells how much of the supply ten wallets hold and how much the creator still holds.
 */

// XRAY_RPC_URL: a key of its own for what a person waits on (holders, rights, pool SOL), apart from the background loops.
const RPC = () => process.env.XRAY_RPC_URL || process.env.SOLANA_RPC_URL || (process.env.SHYFT_API_KEY ? `https://rpc.shyft.to?api_key=${process.env.SHYFT_API_KEY}` : "");
const PUMP_API = "https://frontend-api-v3.pump.fun";
const CACHE_MS = 5 * 60_000;
const SYSTEM = "11111111111111111111111111111111";
/** Lockers that hold tokens until a date: Streamflow, Jupiter Lock, Raydium's LP locker. */
const LOCKERS = new Set(["strmRqUCoQUgGUan5YhzUZa6KqdzwX5L6FpUxfmKg5m", "LocpQgucEQHbqNABEYvBvwoxCPsSbG91A1QaQhQQqjn", "LockrWmn6K5twhz3y9w1dQERbmgSaRkfnTeTKbpofwE"]);

/** What the token's own account lets someone do to holders, read from the mint. */
export interface TokenRights {
  program: "token" | "token-2022";
  /** Can mint more. Null: revoked. */
  mintAuthority: string | null;
  /** Can freeze any holder's tokens. Null: revoked. */
  freezeAuthority: string | null;
  /** Can move or burn anyone's tokens. */
  permanentDelegate?: string;
  /** A program that runs on every transfer. */
  transferHook?: string;
  /** Taken on every transfer, in basis points. */
  transferFeeBps?: number;
  /** New token accounts start frozen. */
  defaultFrozen?: boolean;
  nonTransferable?: boolean;
  /** Can pause all transfers. */
  pauseAuthority?: string;
}

type MintExtension = { extension?: string; state?: Record<string, unknown> };
const TOKEN_2022 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

/** The rights in a jsonParsed mint account; null when it is not a mint. */
export function rightsOf(account: { owner?: string; data?: { parsed?: { type?: string; info?: Record<string, unknown> } } } | null | undefined): TokenRights | null {
  const info = account?.data?.parsed?.info;
  if (!info || account?.data?.parsed?.type !== "mint") return null;
  const str = (v: unknown) => (typeof v === "string" && v ? v : null);
  const out: TokenRights = { program: account?.owner === TOKEN_2022 ? "token-2022" : "token", mintAuthority: str(info.mintAuthority), freezeAuthority: str(info.freezeAuthority) };
  for (const e of (info.extensions as MintExtension[] | undefined) ?? []) {
    const st = e.state ?? {};
    if (e.extension === "permanentDelegate" && str(st.delegate)) out.permanentDelegate = str(st.delegate)!;
    if (e.extension === "transferHook" && str(st.programId)) out.transferHook = str(st.programId)!;
    if (e.extension === "transferFeeConfig") {
      const bps = Number((st.newerTransferFee as { transferFeeBasisPoints?: unknown } | undefined)?.transferFeeBasisPoints ?? 0);
      if (bps > 0) out.transferFeeBps = bps;
    }
    if (e.extension === "defaultAccountState" && st.accountState === "frozen") out.defaultFrozen = true;
    if (e.extension === "nonTransferable") out.nonTransferable = true;
    if (e.extension === "pausableConfig" && str(st.authority)) out.pauseAuthority = str(st.authority)!;
  }
  return out;
}

export interface HolderReport {
  /** Share of supply in the ten largest wallets, pools and program accounts left out, 0..1. */
  top10Share: number;
  /** Share in the single largest wallet. */
  topShare: number;
  /** Share the token sits in program accounts: the pool, locks, vaults. */
  programShare: number;
  /** Share sitting in a locker program until its date; part of programShare. */
  lockedShare?: number;
  /** Of that, the share the creator locked: the lock's own transaction was signed by the creator. */
  creatorLockedShare?: number;
  /** The supply left now, in whole tokens: what was minted, less what was burned. */
  supply?: number;
  /** Who can mint, freeze or move tokens; left out when the mint could not be read. */
  rights?: TokenRights;
  /** The pump.fun creator, when pump.fun says. */
  creator: string | null;
  /** Share of supply the creator still holds; null when the creator is unknown. */
  creatorShare: number | null;
  /** The largest plain wallets with their whole-token balances (pools and programs left out), largest first. */
  wallets?: Array<{ owner: string; amount: number }>;
}

const cache = new Map<string, { at: number; report: HolderReport | null }>();
/** Self-owned token accounts already looked up: a locker's escrow stays one. */
const escrows = new Map<string, { locker: boolean; signers: string[] }>();

/**
 * The transaction that made a token account: whether a locker program took part, and who signed it. Streamflow's escrow
 * owns itself, so its owner names no program; this does, and the signer says whose lock it is. Read once per account.
 */
async function originOf(address: string, f: typeof fetch): Promise<{ locker: boolean; signers: string[] }> {
  const known = escrows.get(address);
  if (known) return known;
  const none = { locker: false, signers: [] };
  const sigs = await historyRpc<Array<{ signature: string }>>("getSignaturesForAddress", [address, { limit: 50 }], f);
  const first = sigs?.at(-1)?.signature;
  if (!first) return none;
  type Key = string | { pubkey: string; signer?: boolean };
  const tx = await historyRpc<{ transaction: { message: { accountKeys: Key[] } } }>("getTransaction", [first, { encoding: "jsonParsed", maxSupportedTransactionVersion: 1 }], f);
  if (!tx) return none;
  const keys = tx.transaction.message.accountKeys;
  const got = { locker: keys.some((k) => LOCKERS.has(typeof k === "string" ? k : k.pubkey)), signers: keys.filter((k): k is { pubkey: string; signer: boolean } => typeof k !== "string" && Boolean(k.signer)).map((k) => k.pubkey) };
  escrows.set(address, got);
  if (escrows.size > 20_000) escrows.clear();
  return got;
}

const PUBLIC_RPC = "https://api.mainnet-beta.solana.com";

async function rpc<T>(method: string, params: unknown[], f: typeof fetch, retry = true): Promise<T | null> {
  return rpcAt<T>(RPC(), method, params, f, retry);
}

async function rpcAt<T>(url: string, method: string, params: unknown[], f: typeof fetch, retry = true): Promise<T | null> {
  try {
    const r = await f(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(8_000) });
    // A rate limit is a moment, not an answer: one more try after a short pause.
    if (r.status === 429 && retry) {
      await new Promise((ok) => setTimeout(ok, 400));
      return rpcAt<T>(url, method, params, f, false);
    }
    return ((await r.json()) as { result?: T }).result ?? null;
  } catch {
    return null;
  }
}

/** The node's Solana RPC for a one-off read (null without one set): what the x-ray reads on request. */
export const solanaRpc = <T>(method: string, params: unknown[]): Promise<T | null> => (RPC() ? rpc<T>(method, params, fetch) : Promise.resolve(null));

const TOKEN_PROGRAMS = ["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"];
const holdingsCache = new Map<string, { at: number; mints: Array<{ mint: string; amount: number }> | null }>();

/**
 * The tokens a wallet holds now (both token programs), largest first; null when the chain could not be read.
 * Cached a minute: the bot asks for the same wallet on every round.
 */
export async function walletHoldings(owner: string, f: typeof fetch = fetch, now = Date.now()): Promise<Array<{ mint: string; amount: number }> | null> {
  const hit = holdingsCache.get(owner);
  if (hit && now - hit.at < 60_000) return hit.mints;
  type Accounts = { value: Array<{ account: { data: { parsed: { info: { mint: string; tokenAmount: { uiAmount: number | null } } } } } }> };
  // Our RPC first; when it refuses (Helius out of its month, 29 Dec) the public one: a few wallets a minute fit its limits.
  // Then Shyft's RPC when its key is set (the server's IP is rate limited on the public one).
  const shyft = process.env.SHYFT_API_KEY ? `https://rpc.shyft.to?api_key=${process.env.SHYFT_API_KEY}` : "";
  const urls = [RPC(), shyft, PUBLIC_RPC].filter((u, i, a) => u && a.indexOf(u) === i);
  const read = async (programId: string) => {
    for (const u of urls) {
      const r = await rpcAt<Accounts>(u, "getTokenAccountsByOwner", [owner, { programId }, { encoding: "jsonParsed" }], f);
      if (r) return r;
    }
    return null;
  };
  const reads = await Promise.all(TOKEN_PROGRAMS.map(read));
  if (reads.every((r) => r === null)) return null;
  const by = new Map<string, number>();
  for (const r of reads) {
    for (const a of r?.value ?? []) {
      const info = a.account.data.parsed.info;
      const amount = info.tokenAmount.uiAmount ?? 0;
      if (amount > 0) by.set(info.mint, (by.get(info.mint) ?? 0) + amount);
    }
  }
  const mints = [...by].map(([mint, amount]) => ({ mint, amount })).sort((a, b) => b.amount - a.amount);
  holdingsCache.set(owner, { at: now, mints });
  if (holdingsCache.size > 5_000) for (const [k, v] of holdingsCache) if (now - v.at > 60_000) holdingsCache.delete(k);
  return mints;
}

const onCurve = (address: string) => {
  try {
    return isOnCurve(fromBase58(address));
  } catch {
    return false;
  }
};

export const holdersEnabled = () => Boolean(RPC());

/** The SOL a PumpSwap pool holds right now, from its wrapped-SOL vault: the tape only knows the last trade it saw. */
export async function poolSolOf(pool: string, f: typeof fetch = fetch): Promise<number | null> {
  if (!RPC()) return null;
  // A pool against USDC or WBTC the x-ray follows: its quote side, in SOL at that token's price now.
  const quote = quoteOfPool(pool);
  const per = quote ? solPerQuote(quote) : 1;
  if (per === null) return null;
  const r = await rpc<{ value: Array<{ account: { data: { parsed: { info: { tokenAmount: { uiAmount: number | null } } } } } }> }>(
    "getTokenAccountsByOwner",
    [pool, { mint: quote ?? "So11111111111111111111111111111111111111112" }, { encoding: "jsonParsed" }],
    f,
  );
  if (!r?.value?.length) return null;
  return r.value.reduce((n, a) => n + (a.account.data.parsed.info.tokenAmount.uiAmount ?? 0), 0) * per;
}

const rightsCache = new Map<string, { at: number; rights: TokenRights | null }>();
/**
 * Who can mint, freeze or move a token, read from its mint account. Apart from the holders: a token as big as USDC has
 * too many accounts for the RPC to rank its holders, and its rights still read.
 */
export async function mintRights(mint: string, f: typeof fetch = fetch, now = Date.now()): Promise<TokenRights | null> {
  if (!RPC()) return null;
  const hit = rightsCache.get(mint);
  if (hit && now - hit.at < CACHE_MS) return hit.rights;
  const a = await rpc<{ value: Parameters<typeof rightsOf>[0] }>("getAccountInfo", [mint, { encoding: "jsonParsed" }], f);
  const rights = rightsOf(a?.value);
  // A failed read is not kept: the next check asks again.
  if (a) rightsCache.set(mint, { at: now, rights });
  if (rightsCache.size > 5_000) for (const [k, v] of rightsCache) if (now - v.at > CACHE_MS) rightsCache.delete(k);
  return rights;
}

/** `knownCreator`: the creator as the stream saw it; pump.fun's own API (the fallback) no longer answers for most coins. */
export async function holderReport(mint: string, f: typeof fetch = fetch, now = Date.now(), knownCreator?: string | null): Promise<HolderReport | null> {
  if (!RPC()) return null;
  const hit = cache.get(mint);
  if (hit && now - hit.at < CACHE_MS) return hit.report;

  const [supply, largest, coin, mintAccount] = await Promise.all([
    rpc<{ value: { uiAmount: number | null } }>("getTokenSupply", [mint], f),
    rpc<{ value: Array<{ address: string; uiAmount: number | null }> }>("getTokenLargestAccounts", [mint], f),
    knownCreator
      ? Promise.resolve({ creator: knownCreator })
      : f(`${PUMP_API}/coins/${mint}`, { signal: AbortSignal.timeout(6_000) })
          .then((r) => (r.ok ? (r.json() as Promise<{ creator?: string }>) : null))
          .catch(() => null),
    mintRights(mint, f, now),
  ]);
  const rights = mintAccount;
  const total = supply?.value.uiAmount ?? 0;
  const accounts = largest?.value ?? [];
  if (!total || !accounts.length) {
    // Only a real empty answer is kept; a failed read (rate limit, timeout) is asked again by the next x-ray.
    if (supply && largest) cache.set(mint, { at: now, report: null });
    return null;
  }

  // Who owns each token account, and is that owner a wallet or a program's account (a pool, a lock)?
  type Parsed = { data?: { parsed?: { info?: { owner?: string } } } } | null;
  const tokenAccounts = await rpc<{ value: Parsed[] }>("getMultipleAccounts", [accounts.map((a) => a.address), { encoding: "jsonParsed" }], f);
  const owners = (tokenAccounts?.value ?? []).map((a) => a?.data?.parsed?.info?.owner ?? null);
  const uniq = [...new Set(owners.filter((o): o is string => Boolean(o)))];
  const ownerInfo = uniq.length ? await rpc<{ value: Array<{ owner: string } | null> }>("getMultipleAccounts", [uniq, { encoding: "base64", dataSlice: { offset: 0, length: 0 } }], f) : null;
  // A plain wallet is owned by the system program, or does not exist as an account at all, and is a point on the
  // curve: a launchpad's vault is owned by an authority with no account of its own, but that authority is off the curve.
  const isWallet = new Map(uniq.map((o, i) => [o, onCurve(o) && (!ownerInfo?.value[i] || ownerInfo.value[i]!.owner === SYSTEM)]));

  const isLock = new Map(uniq.map((o, i) => [o, LOCKERS.has(ownerInfo?.value[i]?.owner ?? "")]));
  const creator = coin?.creator ?? null;
  // Locks among the largest accounts: a locker's own account, or a self-owned one its transaction shows a locker made.
  const lockedBy = new Map<string, string[]>();
  for (const [i, a] of accounts.entries()) {
    const owner = owners[i];
    if (!owner || lockedBy.size >= 5) continue;
    if (!isLock.get(owner) && owner !== a.address) continue;
    const o = await originOf(a.address, f);
    if (isLock.get(owner) || o.locker) {
      isLock.set(owner, true);
      lockedBy.set(a.address, o.signers);
    }
  }
  let programAmount = 0;
  let lockedAmount = 0;
  let creatorLocked = 0;
  const byWallet = new Map<string, number>();
  accounts.forEach((a, i) => {
    const owner = owners[i];
    const amount = a.uiAmount ?? 0;
    if (owner && isLock.get(owner)) lockedAmount += amount;
    if (creator && lockedBy.get(a.address)?.includes(creator)) creatorLocked += amount;
    if (!owner || !isWallet.get(owner)) programAmount += amount;
    else byWallet.set(owner, (byWallet.get(owner) ?? 0) + amount);
  });
  const ranked = [...byWallet.values()].sort((a, b) => b - a);
  let creatorShare: number | null = null;
  if (creator) {
    const mine = await rpc<{ value: Array<{ account: { data: { parsed: { info: { tokenAmount: { uiAmount: number | null } } } } } }> }>(
      "getTokenAccountsByOwner",
      [creator, { mint }, { encoding: "jsonParsed" }],
      f,
    );
    if (mine) creatorShare = mine.value.reduce((n, a) => n + (a.account.data.parsed.info.tokenAmount.uiAmount ?? 0), 0) / total;
  }
  const round = (x: number) => Math.round(x * 1000) / 1000;
  const report: HolderReport = {
    top10Share: round(ranked.slice(0, 10).reduce((a, b) => a + b, 0) / total),
    topShare: round((ranked[0] ?? 0) / total),
    programShare: round(programAmount / total),
    lockedShare: round(lockedAmount / total),
    ...(creator ? { creatorLockedShare: round(creatorLocked / total) } : {}),
    supply: total,
    ...(rights ? { rights } : {}),
    creator,
    creatorShare: creatorShare === null ? null : round(creatorShare),
    wallets: [...byWallet].sort((a, b) => b[1] - a[1]).slice(0, 20).map(([owner, amount]) => ({ owner, amount })),
  };
  cache.set(mint, { at: now, report });
  if (cache.size > 5_000) for (const [k, v] of cache) if (now - v.at > CACHE_MS) cache.delete(k);
  return report;
}
