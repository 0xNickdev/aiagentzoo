import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { HistoryStore } from "../src/chain/history.ts";
import { PumpTape } from "../src/chain/pump.ts";
import { OperatorGraph, openOpGraphDb } from "../src/chain/opgraph.ts";
import { type BgOut, startBackground } from "../src/chain/background.ts";
import { SmartWallets, WalletLedger } from "../src/chain/walletpnl.ts";

const pad = (s: string) => s.padEnd(44, "g");

const launch = (store: HistoryStore, mint: string, dev: string, t0: number, funder: string) => {
  const t = new PumpTape();
  t.apply({ kind: "create", name: "x", symbol: "X", mint, creator: dev, ts: t0 }, t0, `c${mint}`, 100);
  t.apply({ kind: "trade", mint, sol: 1, tokens: 50_000_000, isBuy: true, user: dev, ts: t0, curveSol: 31 }, t0, `d${mint}`, 100);
  t.apply({ kind: "trade", mint, sol: 1, tokens: 50_000_000, isBuy: false, user: dev, ts: t0 + 120_000, curveSol: 31 }, t0 + 120_000, `x${mint}`, 400);
  store.write([{ ...t.historyOf(mint, t0 + 10 * 60_000)!, funder }], t0);
};

const waitFor = (msgs: BgOut[], pred: (m: BgOut) => boolean, ms = 10_000) =>
  new Promise<BgOut>((resolve, reject) => {
    const t0 = Date.now();
    const tick = () => {
      const m = msgs.find(pred);
      if (m) return resolve(m);
      if (Date.now() - t0 > ms) return reject(new Error("timed out"));
      setTimeout(tick, 20);
    };
    tick();
  });

const reader = (dir: string, store: HistoryStore) => new OperatorGraph(openOpGraphDb(join(dir, "opgraph.db"), { readOnly: true }), { src: store.db, readOnly: true });
const opTablesIn = (store: HistoryStore) => (store.db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name LIKE 'op_%'").get() as { n: number }).n;

test("the worker builds the operator graph in opgraph.db; the main thread reads it; prints come by message", async () => {
  const dir = mkdtempSync(join(tmpdir(), "zoo-bg-"));
  const store = new HistoryStore(join(dir, "history.db"));
  try {
    const t0 = Date.now() - 3 * 3_600_000;
    for (let i = 0; i < 4; i++) launch(store, pad(`M${i}`), pad(`Dev${i}`), t0 + i * 60_000, pad("Funder"));
    // An outdated graph: the worker starts a rebuild on its own.
    const setup = new OperatorGraph(openOpGraphDb(join(dir, "opgraph.db")), { src: store.db });
    setup.db.prepare("INSERT INTO op_state (k, v) VALUES ('version', 1)").run();
    setup.db.prepare("INSERT INTO op_members VALUES ('x', 'x', 1, 1)").run();
    setup.db.close();
    const main = reader(dir, store);
    const msgs: BgOut[] = [];
    const bg = startBackground({ dbPath: join(dir, "history.db"), opgraph: true, pnl: false, graphFirstMs: 50, txTokens: 2, pauseMs: 1 }, { onMessage: (m) => msgs.push(m) });
    bg.postPrints([{ mint: pad("M0"), print: { key: "p1", wallets: 2, common: false, creators: [pad("Lone")] } }]);
    await waitFor(msgs, (m) => m.t === "rebuilt");
    const s = main.summary(pad("Dev3"))!;
    assert.equal(s.creators, 5, "four funder-tied devs and the print-tied wallet");
    assert.equal(s.ties.print, 1);
    assert.equal(main.idOf("x"), null, "the old graph is gone");
    assert.equal(opTablesIn(store), 0, "nothing of the graph lands in history.db");
    await bg.stop();
    main.db.close();
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("fills gather on the main thread, the worker writes them and scores the smart list into the file", async () => {
  const dir = mkdtempSync(join(tmpdir(), "zoo-bg-"));
  const store = new HistoryStore(join(dir, "history.db"));
  const file = join(dir, "smart-wallets.json");
  try {
    const ledger = new WalletLedger(null);
    const smart = new SmartWallets(file);
    const now = Date.now();
    for (const w of ["a", "b"]) for (let i = 0; i < 12; i++) {
      ledger.fill(w, `m${i}`, 1, true, now - 1000);
      ledger.fill(w, `m${i}`, w === "a" ? 3 : 2, false, now);
    }
    const msgs: BgOut[] = [];
    const bg = startBackground(
      { dbPath: join(dir, "history.db"), opgraph: false, pnl: true, smartFile: file, scoreFirstMs: 3_600_000 },
      { ledger, smart, clusterOf: () => "same", onMessage: (m) => msgs.push(m), flushMs: 3_600_000 },
    );
    await waitFor(msgs, (m) => m.t === "ready");
    bg.flush();
    assert.equal(ledger.queued, 0);
    for (let i = 0; i < 100 && !(store.db.prepare("SELECT count(*) AS n FROM wallet_pnl").get() as { n: number }).n; i++) await new Promise((r) => setTimeout(r, 20));
    bg.send({ t: "score" });
    await waitFor(msgs, (m) => m.t === "smart");
    assert.ok(existsSync(file));
    assert.deepEqual(smart.current!.wallets.map((w) => w.wallet), ["a"], "one wallet per cluster, the best");
    assert.equal(JSON.parse(readFileSync(file, "utf8")).wallets[0].linked, 1);
    await bg.stop();
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the worker keeps building while the main thread writes the same store", async () => {
  const dir = mkdtempSync(join(tmpdir(), "zoo-bg-"));
  const store = new HistoryStore(join(dir, "history.db"));
  try {
    const t0 = Date.now() - 3 * 3_600_000;
    for (let i = 0; i < 300; i++) launch(store, pad(`M${i}`), pad(`Dev${i}`), t0 + i * 1000, pad(`F${i % 30}`));
    const setup = new OperatorGraph(openOpGraphDb(join(dir, "opgraph.db")), { src: store.db });
    setup.reset();
    setup.db.close();
    const main = reader(dir, store);
    // No waiting at all: any lock the worker held on history.db would fail the main thread's write at once.
    store.db.exec("PRAGMA busy_timeout = 0;");
    const msgs: BgOut[] = [];
    const logs: string[] = [];
    const bg = startBackground({ dbPath: join(dir, "history.db"), opgraph: true, pnl: false, graphFirstMs: 0, txTokens: 5, pauseMs: 0 }, { onMessage: (m) => msgs.push(m), log: (m) => logs.push(m) });
    // Main writes new launches in its own transactions, with reads before the writes, the whole time the worker reads.
    let n = 0;
    const writer = setInterval(() => {
      for (let k = 0; k < 5; k++, n++) launch(store, pad(`N${n}`), pad(`New${n}`), Date.now(), pad(`G${n}`));
    }, 2);
    try {
      await waitFor(msgs, (m) => m.t === "rebuilt", 20_000);
    } finally {
      clearInterval(writer);
      await bg.stop();
    }
    assert.deepEqual(logs.filter((l) => /not updated|locked/.test(l)), []);
    assert.ok(n > 20, `main kept writing (${n})`);
    assert.ok(main.summary(pad("Dev299")), "the graph was built");
    assert.equal(opTablesIn(store), 0);
    main.db.close();
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the worker's startup writes never lock out the main thread's history writes (busy_timeout 1000)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "zoo-bg-"));
  const store = new HistoryStore(join(dir, "history.db"));
  try {
    const now = Date.now();
    // A backlog to prune (pairs past 90 days) and the first flush after a restart (the catch-up's fills).
    new WalletLedger(store.db);
    const put = store.db.prepare("INSERT INTO wallet_pnl (wallet, mint, sol_in, sol_out, first_ts, last_ts) VALUES (?, ?, 1, 0, ?, ?)");
    store.db.exec("BEGIN");
    for (let i = 0; i < 30_000; i++) put.run(`old${i}`, "m", now - 100 * 86_400_000, now - 100 * 86_400_000);
    store.db.exec("COMMIT");
    const ledger = new WalletLedger(null);
    for (let i = 0; i < 60_000; i++) ledger.fill(`w${i % 6000}`, `m${i}`, 0.5, true, now - 1000);
    store.db.exec("PRAGMA busy_timeout = 1000; CREATE TABLE IF NOT EXISTS beat (at INTEGER)");
    const beat = store.db.prepare("INSERT INTO beat (at) VALUES (?)");
    const msgs: BgOut[] = [];
    const bg = startBackground(
      { dbPath: join(dir, "history.db"), opgraph: false, pnl: true, smartFile: join(dir, "smart.json"), scoreFirstMs: 3_600_000 },
      { ledger, smart: new SmartWallets(join(dir, "smart.json")), onMessage: (m) => msgs.push(m), flushMs: 3_600_000 },
    );
    await waitFor(msgs, (m) => m.t === "ready");
    const errors: string[] = [];
    let writes = 0;
    let slowest = 0;
    let beating = true;
    const pulse = (async () => {
      while (beating) {
        const t = performance.now();
        try {
          store.db.exec("BEGIN IMMEDIATE");
          beat.run(Date.now());
          store.db.exec("COMMIT");
          writes++;
        } catch (error) {
          errors.push((error as Error).message);
          try { store.db.exec("ROLLBACK"); } catch { /* none open */ }
        }
        slowest = Math.max(slowest, performance.now() - t);
        await new Promise((r) => setTimeout(r, 3));
      }
    })();
    bg.flush();
    bg.send({ t: "score" });
    await waitFor(msgs, (m) => m.t === "smart", 120_000);
    const count = () => (store.db.prepare("SELECT count(*) AS n FROM wallet_pnl").get() as { n: number }).n;
    for (let i = 0; i < 1500 && count() < 60_000; i++) await new Promise((r) => setTimeout(r, 20));
    beating = false;
    await pulse;
    await bg.stop();
    assert.deepEqual(errors, []);
    assert.equal(count(), 60_000, "the backlog pruned, the flush written");
    assert.ok(writes > 500, `main kept writing (${writes} writes, slowest ${Math.round(slowest)} ms)`);
    assert.ok(slowest < 1000, `slowest main write ${Math.round(slowest)} ms`);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
