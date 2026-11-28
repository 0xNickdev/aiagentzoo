import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { curveCap, FROZEN } from "../src/chain/radar.ts";
import { offCurve, RecordBuilder, washed } from "../src/chain/radar-record.ts";

const H = 3_600_000;
const row = (o: Partial<Parameters<typeof offCurve>[0]>) => ({ id: 1, symbol: "X", creator_id: 1, created_at: 0, cap_peak: 100, cap_peak_at: 1, graduated_at: null, peak_curve_sol: 10, ...o });

test("a peak the curve cannot explain is off the curve; a reading washed by a few wallets is out", () => {
  // 💰: never graduated, yet a 2,000 SOL peak, past a full curve.
  assert.equal(offCurve(row({ cap_peak: 2000 })), true);
  assert.equal(offCurve(row({ cap_peak: 400 })), false);
  assert.equal(offCurve(row({ cap_peak: 6900, graduated_at: 5 })), false);
  // UGY / 💰 / SOL at minute five: top five did ~all the buying, many times the SOL in the curve went through.
  assert.equal(washed({ curveSol: 6.782, solIn: 277.4, top5BuyingPct: 99 }), true);
  assert.equal(washed({ curveSol: 0.185, solIn: 70.7, top5BuyingPct: 94 }), true);
  assert.equal(washed({ curveSol: 63.9, solIn: 65.5, top5BuyingPct: 69 }), false);
  assert.equal(washed({ curveSol: 5, solIn: 60, top5BuyingPct: 60 }), false);
});

test("confirmed record: placeholder and taken-back confirmations do not count, off-curve coins leave", async () => {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE tokens (id INTEGER PRIMARY KEY, mint TEXT, symbol TEXT, creator_id INTEGER, created_at INTEGER, graduated_at INTEGER, cap_peak REAL, cap_peak_at INTEGER, peak_curve_sol REAL); CREATE TABLE wallet_tokens (wallet_id INTEGER, token_id INTEGER, role INTEGER)");
  const ins = db.prepare("INSERT INTO tokens (mint, symbol, creator_id, created_at, graduated_at, cap_peak, cap_peak_at, peak_curve_sol) VALUES (?, ?, 1, 0, ?, ?, ?, ?)");
  ins.run("JEN", "JENSEN", 2 * H, 4000, 3 * H, 85);
  ins.run("OK", "OK", 2 * H, 4000, 3 * H, 85);
  ins.run("WASH", "WASH", null, 2000, 3 * H, 0.9);
  const dir = mkdtempSync(join(tmpdir(), "rec-art-"));
  const marks = join(dir, "marks.jsonl");
  writeFileSync(marks, "");
  const radar = join(dir, "radar.jsonl");
  const L = (o: object) => JSON.stringify(o);
  writeFileSync(
    radar,
    [
      L({ mint: "JEN", symbol: "JENSEN", at: 1, createdAt: 0, capAtSignal: 171, tier: "strong" }),
      L({ kind: "stage", mint: "JEN", stage: "confirmed", at: 2, capAt20: 410.9, devSold: 0, graduated: true }),
      L({ kind: "stage", mint: "JEN", stage: "candidate", at: 3, capAt20: 0, devSold: null, graduated: true }),
      L({ mint: "OK", symbol: "OK", at: 1, createdAt: 0, capAtSignal: 150, tier: "watch" }),
      L({ kind: "stage", mint: "OK", stage: "confirmed", at: 2, capAt20: 200, devSold: 0, graduated: false }),
      L({ mint: "WASH", symbol: "WASH", at: 1, createdAt: 0, capAtSignal: 28.3, tier: "watch" }),
    ].join("\n") + "\n",
  );
  const r = await new RecordBuilder(db, marks, radar, { ...FROZEN, frozenAt: -1 }).update(40 * H);
  assert.deepEqual(r.confirmed.top?.map((x) => x.symbol) ?? [], ["OK"]);
  assert.equal(r.confirmed.n, 1);
  assert.ok(!r.top.some((x) => x.symbol === "WASH"));
  assert.equal(r.picks.n, 2, "the wash coin is out of the picks too");
});
