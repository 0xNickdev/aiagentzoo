import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CtoWatch, ctoOf } from "../src/chain/cto.ts";

const H = 3_600_000;

test("a takeover: approved on DexScreener, or a profile paid after the dev sold out; nothing otherwise", () => {
  const exit = Date.parse("2026-12-05T10:09:00Z");
  // FOLD: dev sold 100% at minute 9, a profile paid about a day later, no takeover order.
  const fold = ctoOf({ devSoldPct: 100, devExitAt: exit, paidAt: exit + 23 * H })!;
  assert.equal(fold.kind, "paid-after-exit");
  assert.equal(fold.line, "dev sold 100%, then the DexScreener profile was paid 23 h later: someone else is carrying it");
  // Paid before the dev sold: the dev's own profile, not a takeover.
  assert.equal(ctoOf({ devSoldPct: 100, devExitAt: exit, paidAt: exit - H }), null);
  // The dev still holds: not a takeover, however late the profile.
  assert.equal(ctoOf({ devSoldPct: 40, devExitAt: exit, paidAt: exit + 5 * H }), null);
  assert.equal(ctoOf({ devSoldPct: null, devExitAt: null, paidAt: exit }), null);
  // An approved order is a takeover even when we never read the dev.
  assert.equal(ctoOf({ devSoldPct: null, devExitAt: null, takeover: true })!.line, "community takeover approved on DexScreener");
  assert.equal(ctoOf({ devSoldPct: 95, devExitAt: exit, takeover: true, claimedAt: exit + 3 * 24 * H })!.line, "community takeover approved on DexScreener, 3 days after the dev sold 95%");
});

test("the takeover list: the first read only fills it, new Solana ones after that go out with the dev's record", async () => {
  let rows: unknown[] = [
    { chainId: "solana", tokenAddress: "OLD", claimDate: "2026-12-06T00:00:00Z" },
    { chainId: "bsc", tokenAddress: "0xabc", claimDate: "2026-12-06T00:00:00Z" },
  ];
  const f = (async () => new Response(JSON.stringify(rows), { status: 200 })) as unknown as typeof fetch;
  const dev = (m: string) => (m === "NEW" ? { symbol: "NEW", createdAt: 1, devSoldPct: 100, devExitAt: 2 } : null);
  const file = join(mkdtempSync(join(tmpdir(), "cto-")), "cto.jsonl");
  const w = new CtoWatch(file, dev, f);
  const told: string[] = [];
  w.onNew = (e) => told.push(`${e.mint}:${e.devGone}`);
  assert.equal(await w.poll(), 1);
  assert.deepEqual(told, [], "nothing old goes out as news");
  rows = [{ chainId: "solana", tokenAddress: "NEW", claimDate: "2026-12-07T00:00:00Z" }, ...rows];
  assert.equal(await w.poll(), 1);
  assert.deepEqual(told, ["NEW:true"]);
  // A restart reads the file and does not tell again.
  const again = new CtoWatch(file, dev, f);
  assert.equal(again.load(), 2);
  const retold: string[] = [];
  again.onNew = (e) => void retold.push(e.mint);
  assert.equal(await again.poll(), 0);
  assert.equal(retold.length, 0);
  assert.equal(again.list()[0]!.mint, "NEW");
});
