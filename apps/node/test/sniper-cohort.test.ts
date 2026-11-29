import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { CohortReader, cohortLine } from "../src/chain/sniper-cohort.ts";

test("wallets that sniped launches together are a cohort with a record", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE wallets (id INTEGER PRIMARY KEY, wallet TEXT, snipes INTEGER); CREATE TABLE wallet_tokens (wallet_id INT, token_id INT, role INT, at INT); CREATE TABLE tokens (id INTEGER PRIMARY KEY, dev_dumped_at INT, pool_drained_at INT, graduated_at INT);");
  const ws = ["a", "b", "c", "d", "bot", "lone"];
  ws.forEach((w, i) => db.prepare("INSERT INTO wallets VALUES (?, ?, ?)").run(i + 1, w, w === "bot" ? 5000 : 10));
  for (let t = 1; t <= 5; t++) {
    db.prepare("INSERT INTO tokens VALUES (?, ?, NULL, ?)").run(t, t <= 4 ? 1 : null, t === 5 ? 1 : null);
    for (const id of [1, 2, 3, 4, 5]) db.prepare("INSERT INTO wallet_tokens VALUES (?, ?, 1, 100)").run(id, t);
  }
  db.prepare("INSERT INTO wallet_tokens VALUES (6, 9, 1, 100)").run();
  const c = new CohortReader(db).read(ws.map((wallet) => ({ wallet, at: 1000 })));
  assert.deepEqual(c, { size: 4, launches: 5, dumped: 4, graduated: 1 });
  assert.equal(cohortLine(c), "4 of the first buyers sniped 5 earlier launches together; 4 of those dumped, 1 graduated");
  assert.equal(new CohortReader(db).read(ws.map((wallet) => ({ wallet, at: 50 }))), null); // nothing before the buy
});
