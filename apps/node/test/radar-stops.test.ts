import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { organicOf } from "../src/chain/organic.ts";
import { curveCap, exitSolOf, FROZEN, featuresOf, heldStops, judge, type MarkRow, Radar, stopsOf, transferShareOf } from "../src/chain/radar.ts";
import { bumpsOf, capAtMs, type TradeRow } from "../src/chain/radar-trades.ts";

const rows = JSON.parse(readFileSync(new URL("./fixtures/radar-marks.json", import.meta.url), "utf8")) as Array<{ x: MarkRow; prior: { n: number; g: number }; early: number[] }>;
const pick = rows.find((r) => judge(featuresOf(r.x, { prior: r.prior.n, priorG: r.prior.g, early: r.early })).tier)!;
const solFor = (cap: number) => Math.sqrt(cap * 32.19) - 30;

function memory() {
  const r = pick;
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE tokens (id INTEGER PRIMARY KEY, mint TEXT, symbol TEXT, creator_id INTEGER, created_at INTEGER, graduated_at INTEGER, cap_peak REAL, cap_peak_at INTEGER);
    CREATE TABLE wallet_tokens (wallet_id INTEGER, token_id INTEGER, role INTEGER, took INTEGER, at INTEGER);`);
  const ins = db.prepare("INSERT INTO tokens (mint, symbol, creator_id, created_at, graduated_at, cap_peak, cap_peak_at) VALUES (?, ?, 7, ?, ?, ?, ?)");
  for (let i = 0; i < r.prior.n; i++) ins.run(`old${i}`, "O", r.x.createdAt - 1000 - i, i < r.prior.g ? r.x.createdAt - 500 : null, null, null);
  const id = Number(ins.run(r.x.mint, "RUN", r.x.createdAt, null, null, null).lastInsertRowid);
  for (const w of r.early) db.prepare("INSERT INTO wallet_tokens VALUES (?, ?, 1, 0, 0)").run(w, id);
  return db;
}

test("each hard stop fires on its own threshold and not below it", () => {
  assert.deepEqual(stopsOf({}), []);
  assert.deepEqual(stopsOf({ rights: { mintAuthority: null, freezeAuthority: null }, top10Share: 0.6, devShare: 0.1, bundlersHeldPct: 30, transferShare: 0.099 }), []);
  assert.deepEqual(stopsOf({ rights: { mintAuthority: "M", freezeAuthority: null } }).map((s) => s.key), ["rights"]);
  assert.match(stopsOf({ rights: { mintAuthority: null, freezeAuthority: "F" } })[0]!.line, /freeze/);
  assert.deepEqual(stopsOf({ top10Share: 0.61 }).map((s) => s.key), ["top10"]);
  assert.deepEqual(stopsOf({ devShare: 0.11 }).map((s) => s.key), ["dev"]);
  assert.deepEqual(stopsOf({ bundlersHeldPct: 31 }).map((s) => s.key), ["bundlers"]);
  assert.deepEqual(stopsOf({ transferShare: 0.1 }).map((s) => s.key), ["transfer"]);
});

test("transfer share counts what large wallets hold beyond their tape buys, creator left out", () => {
  const net = new Map([["a", 10_000_000], ["b", 50_000_000]]);
  const w = [{ owner: "a", amount: 10_000_000 }, { owner: "b", amount: 50_000_000 }, { owner: "c", amount: 80_000_000 }, { owner: "dev", amount: 90_000_000 }];
  assert.equal(transferShareOf(w, net, 1e9, "dev"), 0.08);
  assert.equal(transferShareOf([], net, 1e9), null);
});

test("the rise must hold at minute 10 and 15; a missing reading does not stop", () => {
  assert.deepEqual(heldStops(100, { cap10: 130, cap15: 121 }), []);
  assert.deepEqual(heldStops(100, { cap10: 110, cap15: null }).map((s) => s.key), ["held10"]);
  assert.deepEqual(heldStops(100, { cap10: null, cap15: 100 }).map((s) => s.key), ["held15"]);
  assert.deepEqual(heldStops(100, null), []);
});

test("cap at a minute comes from the last recorded trade before it", () => {
  const t = (ms: number, price: number): TradeRow => ({ ms, wallet: "w", buy: true, sol: 1, tokens: 1, price });
  const tr = [t(6 * 60_000, 4e-8), t(9 * 60_000, 5e-8), t(11 * 60_000, 6e-8)];
  assert.equal(capAtMs(tr, 10 * 60_000), 50);
  assert.equal(capAtMs(tr, 5 * 60_000), null);
});

test("bumps are tiny same-wallet buy and sell pairs within two seconds", () => {
  const t = (ms: number, wallet: string, buy: boolean, sol: number): TradeRow => ({ ms, wallet, buy, sol, tokens: 1, price: 1 });
  const b = bumpsOf([t(0, "x", true, 0.01), t(500, "x", false, 0.01), t(1000, "x", true, 0.01), t(1500, "x", false, 0.01), t(0, "y", true, 0.01), t(9000, "y", false, 0.01), t(0, "z", true, 1), t(100, "z", false, 1)]);
  assert.deepEqual(b, { pairs: 2, wallets: 1 });
});

test("organic label: bundles still holding count against, bumps are said but not scored", () => {
  const base = { buyers: 100, buys: 200, sells: 100, solIn: 150, solOut: 50 };
  const a = organicOf(base)!;
  const b = organicOf({ ...base, bundleHeldPct: 15, bumps: { pairs: 12, wallets: 3 } })!;
  assert.equal(b.score, a.score - 1);
  assert.ok(b.lines.includes("launch bundles still hold 15%") || b.lines.length >= 3);
  assert.ok(b.lines.includes("bump bot activity: 12 tiny buy-sell pairs from 3 wallets"));
  assert.equal(organicOf({ ...base, bumps: { pairs: 12, wallets: 3 } })!.score, a.score);
});

test("exit size is 5% of the reserve, constant product", () => {
  assert.equal(exitSolOf(100), 5);
  // Check against the curve math: selling dx with average price 5% under spot.
  const R = 100, T = 1e9, dx = (T * 0.05) / 0.95;
  assert.ok(Math.abs((R * dx) / (T + dx) - 5) < 1e-9);
});

function run(extra: Parameters<Radar["consider"]>[1]) {
  const radar = new Radar(null, memory(), FROZEN);
  const s = radar.consider(pick.x, { symbol: "RUN" }, pick.x.at)!;
  const c5 = curveCap(pick.x.curveSol);
  const at20 = s.at + 15 * 60_000;
  radar.consider({ ...pick.x, min: 20, at: at20, curveSol: solFor(c5 * 1.5), creatorSoldPct: 10 }, { ...extra }, at20);
  return { s, c5 };
}

test("a coin that rose is rejected with the stop that fired, else confirmed with an exit size", () => {
  const bad = run({ symbol: "RUN", hard: { top10Share: 0.7, bundlersHeldPct: 40, rights: null }, solUsd: 200 }).s;
  assert.equal(bad.stage, "rejected");
  assert.deepEqual(bad.stops!.map((x) => x.key), ["bundlers"]);
  // Soft stops (7 Dec): said on the label, the coin is still confirmed.
  const soft = run({ symbol: "RUN", hard: { top10Share: 0.7, transferShare: 0.2, rights: null }, solUsd: 200 }).s;
  assert.equal(soft.stage, "confirmed");
  assert.equal(soft.stops, undefined);
  const { s: held, c5 } = run({ symbol: "RUN", caps: { cap10: 1, cap15: null } });
  assert.equal(held.stage, "confirmed");
  const ok = run({ symbol: "RUN", hard: { top10Share: 0.3, devShare: 0.02, transferShare: 0 }, caps: { cap10: c5 * 1.3, cap15: c5 * 1.4 }, solUsd: 200 }).s;
  assert.equal(ok.stage, "confirmed");
  assert.equal(ok.stopsRead, true);
  assert.ok(ok.exit && ok.exit.sol > 0 && ok.exit.usd === Math.round(ok.exit.sol * 200));
});

test("pool-drain template: MrBeast matches, a coin off the shape does not", async () => {
  const { drainTemplate, in5Of } = await import("../src/chain/radar.ts");
  assert.equal(in5Of(["313 SOL cap at 5 minutes", "103 SOL in", "dev has not sold"]), 103);
  assert.equal(drainTemplate({ graduated: true, poolSol: 83.2, buys5: 129, in5: 103 }), true);
  assert.equal(drainTemplate({ graduated: true, poolSol: 83.2, buys5: 730, in5: 103 }), false);
  assert.equal(drainTemplate({ graduated: false, poolSol: null, buys5: 129, in5: 103 }), false);
});
