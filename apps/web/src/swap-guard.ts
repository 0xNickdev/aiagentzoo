/** Checks on Jupiter's swap instructions before the wallet signs them (swap.ts). No imports: the tests run it as is. */
export interface GuardIx {
  programId: string;
  accounts: Array<{ pubkey: string }>;
  data: string;
}
const SOL_MINT = "So11111111111111111111111111111111111111112";
const SYSTEM = "11111111111111111111111111111111";
const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const ATA = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
/** The programs a Jupiter swap uses: its router, compute budget, the system program, both token programs, ATAs. */
const SWAP_PROGRAMS = new Set(["JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4", "ComputeBudget111111111111111111111111111111", SYSTEM, TOKEN, "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb", ATA]);

/**
 * Why Jupiter's instructions must not be signed, or null when they are fine: an unknown program, or a system
 * instruction other than a transfer from the wallet into its own wrapped-SOL account.
 */
export function foreignInstruction(list: GuardIx[], owner: string, pda: (seeds: Uint8Array[], program: string) => string, bytes: (a: string) => Uint8Array): string | null {
  const wsol = pda([bytes(owner), bytes(TOKEN), bytes(SOL_MINT)], ATA);
  for (const ix of list) {
    if (!SWAP_PROGRAMS.has(ix.programId)) return `an instruction for an unknown program (${ix.programId.slice(0, 8)})`;
    if (ix.programId !== SYSTEM) continue;
    const data = Uint8Array.from(atob(ix.data), (c) => c.charCodeAt(0));
    const kind = data.length >= 4 ? data[0]! | (data[1]! << 8) | (data[2]! << 16) | (data[3]! << 24) : -1;
    if (kind !== 2) return "a system instruction that is not a plain transfer";
    if (ix.accounts[1]?.pubkey !== wsol) return "a transfer of SOL to an account that is not your wrapped SOL";
  }
  return null;
}

