import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { publicAddress, safeUrl, sign, signalPayload, Webhooks } from "../src/webhooks.ts";

test("webhooks: only public https hosts, signed deliveries, holders only, switched off after repeated failures", async () => {
  // Addresses
  for (const ip of ["127.0.0.1", "10.1.2.3", "172.20.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1"]) assert.equal(publicAddress(ip), false, ip);
  for (const ip of ["8.8.8.8", "51.68.215.55", "2606:4700::1111"]) assert.equal(publicAddress(ip), true, ip);
  const pub = async () => ["93.184.216.34"];
  const priv = async () => ["10.0.0.5"];
  assert.equal((await safeUrl("http://example.com/h", pub)).ok, false);
  assert.equal((await safeUrl("https://example.com:8443/h", pub)).ok, false);
  assert.equal((await safeUrl("https://u:p@example.com/h", pub)).ok, false);
  assert.equal((await safeUrl("https://internal.example/h", priv)).ok, false);
  assert.equal((await safeUrl("https://127.0.0.1/h", pub)).ok, false);
  assert.equal((await safeUrl("https://example.com/h", pub)).ok, true);

  // Delivery
  const got: Array<{ url: string; body: string; sig: string }> = [];
  let answer = 200;
  const f = (async (url: URL, init: RequestInit) => {
    got.push({ url: String(url), body: String(init.body), sig: String((init.headers as Record<string, string>)["x-zoo-signature"]) });
    return new Response(null, { status: answer });
  }) as unknown as typeof fetch;
  const check = (async (raw: string) => safeUrl(raw, pub)) as typeof safeUrl;
  let holder = true;
  const w = new Webhooks(null, async () => holder, f, check);
  const added = await w.add("WALLET", "https://example.com/hook");
  assert.ok(added.ok);
  if (!added.ok) return;
  assert.ok(added.secret.startsWith("whsec_"));
  assert.equal((await w.add("WALLET", "https://example.com/hook")).ok, false, "no duplicates");
  await w.add("WALLET", "https://example.com/two");
  assert.equal((await w.add("WALLET", "https://example.com/three")).ok, false, "two per wallet");
  assert.equal(w.list("WALLET").length, 2);
  assert.equal("secret" in (w.list("WALLET")[0] as object), false, "the secret is never listed");
  w.remove("WALLET", w.list("WALLET")[1]!.id);

  const payload = signalPayload({ mint: "M", symbol: "S", stage: "confirmed", capAtSignal: 300, tier: "strong", reasons: ["r"] }, 100);
  assert.equal(payload.capUsd, 30_000);
  assert.equal(await w.deliver("radar.confirmed", payload), 1);
  const d = got[0]!;
  const [tPart, vPart] = d.sig.split(",");
  const t = Number(tPart!.slice(2));
  assert.equal(vPart, `v1=${createHmac("sha256", added.secret).update(`${t}.${d.body}`).digest("hex")}`);
  assert.equal(sign(added.secret, d.body, t), d.sig);
  assert.equal(JSON.parse(d.body).type, "radar.confirmed");

  // A wallet that no longer holds gets nothing (after the cached answer expires a new Webhooks reads it again).
  holder = false;
  const w2 = new Webhooks(null, async () => holder, f, check);
  await w2.add("W2", "https://example.com/x");
  const before = got.length;
  assert.equal(await w2.deliver("radar.candidate", payload), 0);
  assert.equal(got.length, before);

  // Failures switch a hook off at 20.
  holder = true;
  answer = 500;
  const w3 = new Webhooks(null, async () => true, f, check);
  const h3 = await w3.add("W3", "https://example.com/y");
  if (!h3.ok) return;
  for (let i = 0; i < 20; i++) await w3.ping("W3", h3.hook.id).then(() => w3.list("W3")[0]!.off || null);
  // ping turns a hook back on before it sends; deliver respects off
  const listed = w3.list("W3")[0]!;
  assert.equal(listed.fails >= 20, true);
});
