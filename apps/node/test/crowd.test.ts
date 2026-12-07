import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { CROWD, CrowdBook, crowdFires, crowdOf, CrowdSignals } from "../src/chain/crowd.ts";
import { WalletLedger } from "../src/chain/walletpnl.ts";
import { Webhooks } from "../src/webhooks.ts";

const DAY = 86_400_000;

test("the ledger's daily pass hands the crowd book every wallet with 10+ coins sold, bought with 0.05 SOL or more", async () => {
  const db = new DatabaseSync(":memory:");
  const l = new WalletLedger(db);
  const now = Date.now();
  const trade = (w: string, n: number, inSol: number, outSol: number) => {
    for (let i = 0; i < n; i++) {
      l.fill(w, `m${w}${i}`, inSol, true, now - DAY);
      if (outSol) l.fill(w, `m${w}${i}`, outSol, false, now - DAY);
    }
  };
  trade("retail", 12, 0.5, 0.2); // 12 sold, all at a loss
  trade("winner", 12, 0.5, 1);
  trade("tiny", 12, 0.01, 0.005); // under 0.05 SOL in: not counted
  trade("new", 4, 0.5, 0.2); // too few
  l.flush();
  const rows: Array<{ wallet: string; sold: number; wins: number }> = [];
  await l.score(now, {}, { book: (wallet, sold, wins) => rows.push({ wallet, sold, wins }) });
  assert.deepEqual(rows.sort((a, b) => a.wallet.localeCompare(b.wallet)), [
    { wallet: "retail", sold: 12, wins: 0 },
    { wallet: "winner", sold: 12, wins: 12 },
  ]);
  const book = CrowdBook.fromCounts(rows, now);
  assert.deepEqual(book.losers, ["retail"]);
  assert.deepEqual(book.others, ["winner"]);
});

test("crowd read: early buyers only (five minutes, 0.1 SOL), experienced from the book, losers' share", () => {
  const book = new CrowdBook();
  book.set({ at: 0, losers: ["L1", "L2", "L3", "L4"], others: ["W1"] });
  const buyers = [
    { wallet: "L1", afterMs: 10_000, sol: 0.5 },
    { wallet: "L2", afterMs: 60_000, sol: 0.1 },
    { wallet: "L3", afterMs: 299_000, sol: 2 },
    { wallet: "W1", afterMs: 30_000, sol: 1 },
    { wallet: "L4", afterMs: 301_000, sol: 1 }, // too late
    { wallet: "x", afterMs: 5_000, sol: 0.09 }, // too small
    { wallet: "fresh", afterMs: 5_000, sol: 3 },
  ];
  const c = crowdOf(buyers, book);
  assert.deepEqual(c, { early: 5, experienced: 4, losers: 3, share: 0.75 });
  assert.equal(crowdFires(c, 41, false), true);
  assert.equal(crowdFires(c, 39, false), false, "under 40 SOL at minute five");
  assert.equal(crowdFires(c, 200, true), false, "graduated by minute five");
  assert.equal(crowdFires({ ...c, experienced: 2, losers: 2, share: 1 }, 100, false), false, "fewer than three experienced");
  assert.equal(crowdFires({ ...c, losers: 2, share: 0.5 }, 100, false), false, "losers under 60%");
  assert.equal(crowdFires(crowdOf([], book), 100, false), false);
  assert.equal(CROWD.minLoserShare, 0.6);
});

test("the book is read from the worker's file and keeps yesterday's on a broken file", () => {
  const dir = mkdtempSync(join(tmpdir(), "crowd-"));
  const file = join(dir, "crowd-book.json");
  CrowdBook.write(file, { at: 5, losers: ["a"], others: ["b"] });
  const book = new CrowdBook(file);
  assert.equal(book.size, 2);
  assert.equal(book.kindOf("a"), 2);
  assert.equal(book.kindOf("b"), 1);
  assert.equal(book.kindOf("c"), null);
  writeFileSync(file, "{broken");
  book.reload();
  assert.equal(book.size, 2);
});

test("signals: once per coin, outcome a day later from the peak after the signal, restored from the file", () => {
  const dir = mkdtempSync(join(tmpdir(), "crowd-"));
  const file = join(dir, "crowd.jsonl");
  const now = Date.now();
  const s = new CrowdSignals(file);
  const fired: string[] = [];
  s.onSignal = (x) => fired.push(x.mint);
  const base = { symbol: "X", createdAt: now - 2 * DAY, at: now - 2 * DAY + 300_000, capAtSignal: 50, crowd: { early: 90, experienced: 80, losers: 70, share: 0.875 } };
  assert.equal(s.add({ mint: "A", ...base }), true);
  assert.equal(s.add({ mint: "A", ...base }), false);
  assert.equal(s.add({ mint: "B", ...base }), true);
  assert.equal(s.add({ mint: "C", ...base, at: now - 60_000 }), true);
  assert.deepEqual(fired, ["A", "B", "C"]);
  const peaks: Record<string, { capPeak: number; capPeakAt: number; graduated: boolean }> = {
    A: { capPeak: 150, capPeakAt: base.at + 600_000, graduated: true },
    B: { capPeak: 400, capPeakAt: base.at - 1, graduated: false }, // peaked before the signal: counts as 1x
  };
  assert.equal(s.grade((m) => peaks[m] ?? null, now), 2, "C is not a day old");
  const st = s.stats(now);
  assert.deepEqual(st, { graded: 2, x2Pct: 50, x3Pct: 50, graduatedPct: 50 });
  assert.equal(s.signals(now, 60 * 60_000).length, 2, "the newest held back an hour");
  const again = new CrowdSignals(file);
  assert.equal(again.load(now), 3);
  assert.deepEqual(again.signals(now).find((x) => x.mint === "A")!.outcome!.peakX, 3);
  assert.deepEqual(again.signals(now).find((x) => x.mint === "B")!.outcome!.peakX, 1);
  assert.ok(readFileSync(file, "utf8").includes('"kind":"outcome"'));
});

test("webhooks made before the crowd event took every event: they get it too", () => {
  const dir = mkdtempSync(join(tmpdir(), "crowd-"));
  const file = join(dir, "webhooks.json");
  const old = { id: "h", wallet: "w", url: "https://a.example/x", secret: "s", createdAt: 0, fails: 0, off: false, lastOkAt: null, lastError: null };
  writeFileSync(file, JSON.stringify([{ ...old, events: ["radar.candidate", "radar.confirmed"] }, { ...old, id: "k", events: ["radar.confirmed"] }]));
  const h = new Webhooks(file, async () => true);
  const list = h.list("w");
  assert.deepEqual(list.find((x) => x.id === "h")!.events, ["radar.candidate", "radar.confirmed", "radar.crowd", "token.cto"]);
  assert.deepEqual(list.find((x) => x.id === "k")!.events, ["radar.confirmed"]);
});

test("the crowd alert for holders' chats names the crowd, the cap and the Lab's record, and is not a call to buy", async () => {
  const { crowdAlert } = await import("../src/telegram.ts");
  const text = crowdAlert({ mint: "M1", symbol: "<b>X", capAtSignal: 60, crowd: { experienced: 12, losers: 9 } });
  assert.match(text, /Crowd signal/);
  assert.match(text, /9 of 12 seasoned early buyers/);
  assert.match(text, /&lt;b&gt;X/, "the ticker is escaped");
  assert.match(text, /Not a call to buy/);
});
