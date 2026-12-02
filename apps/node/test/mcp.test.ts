import assert from "node:assert/strict";
import { test } from "node:test";
import { answer } from "../src/routes/mcp.ts";

test("mcp: initialize, list tools, refuse a bad mint, ignore notifications", async () => {
  const ctx = { self: "http://127.0.0.1:1" };
  const init = (await answer({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } }, ctx)) as { result: { protocolVersion: string; capabilities: { tools: object } } };
  assert.equal(init.result.protocolVersion, "2025-03-26");
  assert.ok(init.result.capabilities.tools);
  const list = (await answer({ jsonrpc: "2.0", id: 2, method: "tools/list" }, ctx)) as { result: { tools: Array<{ name: string; inputSchema: object }> } };
  assert.deepEqual(list.result.tools.map((t) => t.name), ["pre_trade_check", "token_verdict", "token_market", "odds_record", "backtest_strategy"]);
  const bad = (await answer({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "pre_trade_check", arguments: { mint: "nope" } } }, ctx)) as { result: { isError: boolean } };
  assert.equal(bad.result.isError, true);
  assert.equal(await answer({ jsonrpc: "2.0", method: "notifications/initialized" }, ctx), null);
  const unknown = (await answer({ jsonrpc: "2.0", id: 4, method: "nope" }, ctx)) as { error: { code: number } };
  assert.equal(unknown.error.code, -32601);
});
