/**
 * A stable code for every reason the check gives, so a bot can branch on `codes` instead of parsing `reasons`.
 * `codes[i]` is the code of `reasons[i]`. The wording of a reason may change; its code does not. A reason this table
 * does not know reads "other" (the tests hold every reason the check writes to a code).
 */
const TABLE: Array<[RegExp, string]> = [
  // The creator
  [/^the creator sold \d/, "creator_sold"],
  [/^the creator has sold \d/, "creator_selling"],
  [/^this creator dumped \d+ of their/, "creator_dumps_launches"],
  [/^its dev dumped \d+ of \d+ launches/, "creator_dumps_launches"],
  [/: launch spam, not a project$/, "launch_spam"],
  [/^the creator launched \d+ tokens/, "creator_many_launches"],
  [/^the wallet that funded this creator also funded/, "funder_ring"],
  [/keep sniping this creator's other launches/, "creator_crew"],
  [/^the dev sold to shake out the snipers/, "creator_buyback_crew"],
  [/^the dev who launched it dumps their launches and already sold/, "dev_gone"],
  [/^this dev sells early, yet/, "runner_dev"],
  [/^the creator no longer holds any of it, but never sold/, "creator_bag_moved"],
  // Who is behind it when the wallet is new
  [/^launched with (the same tool setup as|a tool setup built like that of)/, "tool_print"],
  [/^the dev signed transactions together with/, "operator"],
  [/^this dev shares .* other launch wallets?;/, "operator_graph"],
  [/biggest buyers were paid from/, "funded_buyers"],
  // Bundles and snipers
  [/wallets bought [\d.]+% of the supply in the launch block/, "launch_bundle"],
  [/wallets bought it in bundles \(four or more in one block\)/, "bundlers"],
  [/wallets that bought in the first 5 seconds still hold/, "early_wallets_hold"],
  [/first-second wallets have sniped launches together before/, "sniper_ring"],
  [/serial snipers? got in first/, "serial_snipers"],
  [/^one operator: the .* this token links to .* tied to this dev on chain/, "socials_operator"],
  [/this token links to .* is also on \d+ other launch/, "socials_reused"],
  // Holders
  [/^one wallet holds \d/, "top_wallet"],
  [/^the 10 largest wallets hold/, "top10_wallets"],
  [/^the top 5 buyers took/, "top5_buying"],
  // Trading
  [/^nobody has bought it$/, "no_buyers"],
  [/^only \d+ wallets? (has|have) bought it$/, "few_buyers"],
  [/^sells outnumber buys/, "sells_outnumber"],
  [/of the trading is wallets selling back what they just bought/, "wash_trading"],
  [/passed one bag between two wallets through the pool/, "wash_trading"],
  [/bought and sold it in the same transaction \d+ times/, "bump_bot"],
  [/^graduated, but the pool is down to/, "pool_dead"],
  [/the curve is back where it opened/, "curve_dead"],
  [/^the wallet that opened this pool took the liquidity back/, "liquidity_pulled"],
  [/^the wallet that opened this pool opened and emptied/, "pools_emptied"],
  // The mint's rights
  [/can still freeze any holder's tokens/, "freeze_authority"],
  [/a permanent delegate$/, "permanent_delegate"],
  [/can pause every transfer/, "pause_authority"],
  [/tokens start frozen until/, "default_frozen"],
  [/^it cannot be transferred/, "non_transferable"],
  [/^the supply is not fixed/, "mint_authority"],
  [/a transfer hook$/, "transfer_hook"],
  [/^every transfer pays a .*% fee/, "transfer_fee"],
  // Not known
  [/so there is no chain record to check$/, "no_record"],
  [/^trades before we watched could not be read yet$/, "partial_read"],
];

export const reasonCode = (reason: string): string => TABLE.find(([re]) => re.test(reason))?.[1] ?? "other";

export const reasonCodes = (reasons: string[]): string[] => reasons.map(reasonCode);

/** Every code the check can give, for the docs and the tests. */
export const REASON_CODES: string[] = [...new Set(TABLE.map(([, c]) => c))];
