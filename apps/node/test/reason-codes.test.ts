import assert from "node:assert/strict";
import { test } from "node:test";
import { DEV_GONE_REASON, PARTIAL_NOTE, rightsWarnings } from "../src/chain/check.ts";
import { REASON_CODES, reasonCode, reasonCodes } from "../src/chain/reason-codes.ts";

test("every reason the check writes has a stable code, one per reason in the same order", () => {
  const rights = rightsWarnings("x", { freezeAuthority: "a", permanentDelegate: "a", pauseAuthority: "a", defaultFrozen: true, nonTransferable: true, mintAuthority: "a", transferHook: "a", transferFeeBps: 250 } as never);
  assert.deepEqual(reasonCodes(rights.map((r) => r.text)), ["freeze_authority", "permanent_delegate", "pause_authority", "default_frozen", "non_transferable", "mint_authority", "transfer_hook", "transfer_fee"]);
  const samples: Record<string, string> = {
    "the creator sold 92% of their own bag": "creator_sold",
    "12 wallets bought 37.5% of the supply in the launch block and have sold 80% of it": "launch_bundle",
    "launched with the same tool setup as 14 other wallets in two days; their creators dumped 9 of 11": "tool_print",
    "the dev signed transactions together with 3 other wallets: one operator, whose other wallets launched 5 coins": "operator",
    "4 of its 20 biggest buyers were paid from one wallet and took 18% of the supply; they still hold 12%": "funded_buyers",
    "the 10 largest wallets hold 61% of the supply": "top10_wallets",
    "sells outnumber buys 40 to 12": "sells_outnumber",
    "a bot bought and sold it in the same transaction 6 times to keep it on the front page": "bump_bot",
    "only 1 wallet has bought it": "few_buyers",
    [DEV_GONE_REASON]: "dev_gone",
    [PARTIAL_NOTE]: "partial_read",
    "something the table never saw": "other",
  };
  for (const [r, c] of Object.entries(samples)) assert.equal(reasonCode(r), c, r);
  assert.ok(REASON_CODES.every((c) => /^[a-z0-9_]+$/.test(c)));
});
