import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { FROZEN, featuresOf, judge, type MarkRow, Radar, reasonsOf, scoreOf } from "../src/chain/radar.ts";

/** Real 5-minute readings from north's chain-marks.jsonl, with the long-memory inputs and the scores trial.js gave them on the VPS. */
const rows = JSON.parse(readFileSync(new URL("./fixtures/radar-marks.json", import.meta.url), "utf8")) as Array<{
  x: MarkRow;
  prior: { n: number; g: number };
  early: number[];
  scores: Record<"RB" | "G" | "R3" | "R10", number>;
}>;

test("radar scores real readings exactly as trial.js did", () => {
  assert.ok(rows.length >= 4);
  for (const r of rows) {
    const f = featuresOf(r.x, { prior: r.prior.n, priorG: r.prior.g, early: r.early });
    for (const k of ["RB", "G", "R3", "R10"] as const) assert.equal(scoreOf(FROZEN.models[k]!, f), r.scores[k], `${r.x.mint} ${k}`);
  }
});

test("tiers follow the frozen cut-offs, reasons are plain words", () => {
  for (const r of rows) {
    const f = featuresOf(r.x, { prior: r.prior.n, priorG: r.prior.g, early: r.early });
    const j = judge(f);
    const strong = r.scores.RB >= FROZEN.models.RB.top05 || r.scores.G >= FROZEN.models.G.top05;
    const watch = r.scores.RB >= FROZEN.models.RB.top1 || r.scores.G >= FROZEN.models.G.top1;
    assert.equal(j.tier, strong ? "strong" : watch ? "watch" : null);
    const reasons = reasonsOf(FROZEN.models.RB, f);
    assert.ok(reasons.length <= 3);
    for (const s of reasons) assert.doesNotMatch(s, /—|NaN|undefined/);
  }
});

/** A history.db with only what the radar reads, filled so the lookup gives the fixture's inputs. */
function memory(r: (typeof rows)[number]) {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE tokens (id INTEGER PRIMARY KEY, mint TEXT, creator_id INTEGER, created_at INTEGER, graduated_at INTEGER, cap_peak REAL, cap_peak_at INTEGER);
    CREATE TABLE wallet_tokens (wallet_id INTEGER, token_id INTEGER, role INTEGER, took INTEGER, at INTEGER);`);
  const ins = db.prepare("INSERT INTO tokens (mint, creator_id, created_at, graduated_at) VALUES (?, 7, ?, ?)");
  for (let i = 0; i < r.prior.n; i++) ins.run(`old${i}`, r.x.createdAt - 1000 - i, i < r.prior.g ? r.x.createdAt - 500 : null);
  const id = Number((ins.run(r.x.mint, r.x.createdAt, null) as { lastInsertRowid: number | bigint }).lastInsertRowid);
  // A later launch of the same dev does not count as prior.
  ins.run("later", r.x.createdAt + 1000, null);
  for (const w of r.early) db.prepare("INSERT INTO wallet_tokens VALUES (?, ?, 1, 0, 0)").run(w, id);
  db.prepare("INSERT INTO wallet_tokens VALUES (999999, ?, 2, 0, 0)").run(id);
  return db;
}

test("live radar reads the long memory like trial.js and signals once, with outcome and record", () => {
  const dir = mkdtempSync(join(tmpdir(), "radar-"));
  const file = join(dir, "radar.jsonl");
  const r = rows.find((o) => o.prior.n > 0 && o.scores.RB >= FROZEN.models.RB.top1) ?? rows[0]!;
  const db = memory(r);
  const radar = new Radar(file, db);
  assert.deepEqual(radar.lookup(r.x.mint), { prior: r.prior.n, priorG: r.prior.g, early: r.early });
  const s = radar.consider(r.x, { symbol: "TEST" }, r.x.at);
  assert.ok(s);
  assert.equal(s.scores.RB, Math.round(r.scores.RB * 1000) / 1000);
  assert.equal(radar.consider(r.x, { symbol: "TEST" }, r.x.at), null, "one signal per coin");
  assert.equal(new Radar(null, db).consider(r.x, { symbol: "X", skip: true }), null, "mayhem and non-SOL skipped");
  assert.equal(new Radar(null, db).consider({ ...r.x, graduated: true }, { symbol: "X" }), null);
  assert.equal(new Radar(null, db).consider({ ...r.x, min: 20 }, { symbol: "X" }), null);
  // Confirmed at minute twenty: up 20% since minute five.
  const c5 = s.capAtSignal;
  radar.consider({ ...r.x, min: 20, at: r.x.at + 15 * 60_000, curveSol: Math.sqrt(c5 * 1.5 * 32.19) - 30, creatorSoldPct: 0 }, { symbol: "TEST" });
  assert.equal(s.stage, "confirmed");

  // The coin ran to 3x the cap at the signal and graduated.
  radar.refresh(() => ({ cap: s.capAtSignal * 3, graduated: true }), r.x.at + 60_000);
  assert.equal(s.outcome?.peakX, 3);
  assert.equal(s.outcome?.graduated, true);
  // A lower cap later does not lower the peak.
  radar.refresh(() => ({ cap: s.capAtSignal, graduated: false }), r.x.at + 120_000);
  assert.equal(s.outcome?.peakX, 3);

  const back = new Radar(file, db);
  assert.equal(back.load(r.x.at + 2 * 3_600_000), 1);
  const again = back.signals(r.x.at + 2 * 3_600_000)[0]!;
  assert.equal(again.outcome?.peakX, 3);
  assert.equal(back.signals(r.x.at + 30 * 60_000, 60 * 60_000).length, 0, "the public hour holds it back");
  const st = back.stats(r.x.at + 25 * 3_600_000);
  assert.equal(st.all.n, 1);
  assert.equal(st.all.x2, 1);
  assert.equal(st.all.x5, 0);
  assert.equal(st.all.graduated, 1);
  // Past a week it leaves memory.
  back.refresh(() => null, r.x.at + 8 * 24 * 3_600_000);
  assert.equal(back.size, 0);
});

test("the bot's runner alert is short and says what it is not", async () => {
  const { runnerAlert } = await import("../src/telegram.ts");
  const text = runnerAlert({ mint: "So11111111111111111111111111111111111111112", symbol: "A<B", at: 0, capAtSignal: 42.5, tier: "strong", stage: "candidate", reasons: ["269 buyers in 5 minutes", "149 SOL in", "no bundles holding", "extra"] });
  assert.match(text, /Runner radar · early, not confirmed/);
  assert.match(text, /\$A&lt;B/);
  assert.match(text, /42\.5 SOL cap at the signal/);
  assert.equal(text.split("\n").filter((l) => l.startsWith("• ")).length, 3);
  assert.match(text, /Not a call to buy/);
  assert.doesNotMatch(text, /—/);
});

test("today's scored count survives a restart: day file first, else the marks file read backwards", async () => {
  const { writeFileSync } = await import("node:fs");
  const { countMarksSince } = await import("../src/chain/radar.ts");
  const dir = mkdtempSync(join(tmpdir(), "radar-day-"));
  const now = Date.parse("2026-11-26T12:00:00Z");
  const mid = Date.parse("2026-11-26T00:00:00Z");
  const marks = join(dir, "chain-marks.jsonl");
  const lines = [
    { min: 5, at: mid - 60_000 },
    { min: 5, at: mid + 1_000 },
    { min: 20, at: mid + 2_000 },
    { min: 5, at: mid + 3_000, graduated: true },
    { min: 5, at: mid + 4_000 },
  ];
  writeFileSync(marks, lines.map((l) => JSON.stringify({ mint: "m", ...l })).join("\n") + "\n");
  assert.equal(countMarksSince(marks, mid, 16), 2, "small chunks split lines and still count");
  const day = join(dir, "radar-day.json");
  assert.equal(new Radar(null, null).restoreDay(day, marks, now), 2);
  writeFileSync(day, JSON.stringify({ day: "2026-11-26", n: 41 }));
  const r = new Radar(null, null);
  assert.equal(r.restoreDay(day, marks, now), 41);
  writeFileSync(day, JSON.stringify({ day: "2026-11-25", n: 99 }));
  assert.equal(new Radar(null, null).restoreDay(day, marks, now), 2, "yesterday's file is ignored");
  assert.equal(r.lastSignalAt(), null);
});

test("radar: the signal file is read line by line across chunk edges, multibyte tickers intact", async () => {
  const { linesOf } = await import("../src/chain/radar.ts");
  const { mkdtempSync, writeFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const f = join(mkdtempSync(join(tmpdir(), "radar-lines-")), "x.jsonl");
  const lines = ['{"s":"日本語のコイン"}', "", '{"s":"🚀🚀"}', '{"s":"plain"}'];
  writeFileSync(f, lines.join("\n"));
  for (const chunk of [1, 2, 3, 7, 64]) assert.deepEqual([...linesOf(f, chunk)], lines);
});
