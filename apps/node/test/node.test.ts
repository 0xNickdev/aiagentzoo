import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { assertSigned, createEvent, Enclosure, FeedLedger, Identity, PeerDirectory, signEvent, verifyChain } from "@aiagentzoo/sdk";
import { nightOf, nightWatch, type Observation } from "../src/agents/nightWatch.ts";
import { createNodeServer } from "../src/server.ts";

const MINT = "6ReKEafCz73AxMeR2EYs9bKjQi8Lt4TgFfTVBZ6Lpump";

const obs = (over: Partial<Observation> = {}): Observation => ({
  mint: MINT,
  symbol: "SILK",
  name: "silk road",
  source: "pump",
  createdAt: 1,
  creator: "c",
  hasSocials: false,
  complete: false,
  marketCapUsd: 5000,
  market: { priceUsd: 0.001, liquidityUsd: 50, volume24hUsd: 9000, priceChange24h: -95, buys24h: 10, sells24h: 40, dex: "pumpswap", url: null },
  seenAt: 1,
  scout: "raven",
  ...over,
});

test("nightOf rolls over at the brief time", () => {
  assert.equal(nightOf(Date.UTC(2026, 9, 6, 6, 59), "07:00"), "2026-10-06");
  assert.equal(nightOf(Date.UTC(2026, 9, 6, 7, 0), "07:00"), "2026-10-07");
  assert.equal(nightOf(Date.UTC(2026, 9, 6, 23, 0), "07:00"), "2026-10-07");
});

test("a signed signal over HTTP reaches the beaver, and retired endpoints answer 410", async () => {
  const canyon = { id: "canyon.zoo", identity: Identity.generate(), operator: "op" };
  const north = Identity.generate();
  const ledger = new FeedLedger();
  ledger.deposit("keeper", 1000);
  const enclosure = new Enclosure({
    node: canyon,
    keeper: "keeper",
    ledger,
    peers: new PeerDirectory([{ id: "north.zoo", url: "http://unused", publicKey: north.publicKey }]),
    agents: nightWatch({
      role: "canyon",
      nodes: { north: "north.zoo", marsh: "marsh.zoo", canyon: canyon.id },
      briefAt: "07:00",
      scanEveryMs: 60_000,
    }),
  });
  await enclosure.lockStake();
  const server = createNodeServer({ enclosure, adminToken: "t" });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const base = `http://localhost:${(server.address() as AddressInfo).port}`;

  try {
    const signal = signEvent(
      createEvent({ kind: "signal", type: "observations", from: { node: "north.zoo", agent: "hedgehog" }, to: { node: canyon.id, agent: "beaver" }, payload: { items: [obs({ seenAt: Date.now() })] } }),
      north,
    );
    const delivered = await (await fetch(`${base}/v1/events`, { method: "POST", body: JSON.stringify(signal) })).json();
    assert.deepEqual(delivered, { accepted: true });
    await (enclosure as any).agents.get("beaver").queue;
    assert.equal(Object.keys((await enclosure.store.get<Record<string, unknown>>(`obs:${nightOf(Date.now(), "07:00")}`)) ?? {}).length, 1);

    const forged = { ...signal, payload: { items: [obs({ symbol: "EVIL" })] } };
    const rejected = await (await fetch(`${base}/v1/events`, { method: "POST", body: JSON.stringify(forged) })).json();
    assert.equal(rejected.accepted, false);

    assert.equal((await fetch(`${base}/v1/agents/beaver/wake`, { method: "POST" })).status, 401);
    await (await fetch(`${base}/v1/agents/beaver/wake`, { method: "POST", headers: { authorization: "Bearer t" } })).json();
    // The canyon runs the beaver alone now: no tortoise, no heron, no koi.
    assert.deepEqual(enclosure.snapshot().map((a) => a.name), ["beaver"]);

    // Retired endpoints fail clearly, and a 0x address is told the zoo reads Solana only.
    for (const path of ["/v1/artifacts/latest", "/v1/briefs", "/v1/evolution", "/v1/koi", "/v1/gene", "/v1/asks"]) {
      const r = await fetch(`${base}${path}`);
      assert.equal(r.status, 410, path);
      assert.equal((await r.json()).gone, true);
    }
    assert.equal((await fetch(`${base}/v1/ask`, { method: "POST", body: "{}" })).status, 410);
    assert.equal((await fetch(`${base}/v1/rpc`, { method: "POST", body: "{}" })).status, 410);
    const evm = await fetch(`${base}/v1/xray/0x1234567890abcdef1234567890abcdef12345678`);
    assert.equal(evm.status, 410);
    assert.match((await evm.json()).error, /^Solana only/);

    const log = await (await fetch(`${base}/v1/log?limit=1000`)).json();
    assert.equal(verifyChain(log), null);
  } finally {
    server.close();
  }
});

import { generateKeyPairSync, sign as edSign } from "node:crypto";
import { base58Decode, sessionMessage, verifyGuardian } from "../src/guardian.ts";
import { PassportIndex } from "../src/passport.ts";

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function base58Encode(bytes: Uint8Array): string {
  let n = 0n;
  for (const b of bytes) n = n * 256n + BigInt(b);
  let out = "";
  while (n > 0n) {
    out = B58[Number(n % 58n)] + out;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    out = "1" + out;
  }
  return out;
}

/** A Solana-style wallet: base58 ed25519 address that signs raw message bytes. */
function wallet() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const raw = Buffer.from(publicKey.export({ format: "jwk" }).x!, "base64url");
  const address = base58Encode(raw);
  const session = (issued = new Date(), ttl = 3_600_000) => {
    const message = sessionMessage(address, issued.toISOString(), new Date(issued.getTime() + ttl).toISOString());
    return { publicKey: address, message, signature: edSign(null, Buffer.from(message), privateKey).toString("base64") };
  };
  return { address, raw, session };
}

test("a guardian session names the site; the old message without it only verifies if issued before the change", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const address = base58Encode(Buffer.from(publicKey.export({ format: "jwk" }).x!, "base64url"));
  const signed = (message: string) => ({ publicKey: address, message, signature: edSign(null, Buffer.from(message), privateKey).toString("base64") });
  const legacy = (i: string, e: string) => ["ZOOAI AGENCY guardian session", "", "Sign in as a guardian. This is not a transaction and costs nothing.", "", `Wallet: ${address}`, `Issued: ${i}`, `Expires: ${e}`].join("\n");
  const later = Date.parse("2026-12-05T10:00:00Z");
  const i = new Date(later - 60_000).toISOString();
  const e = new Date(later + 3_600_000).toISOString();
  assert.match(sessionMessage(address, i, e), /^Domain: zooaiagency\.com$/m);
  assert.equal(verifyGuardian(signed(sessionMessage(address, i, e)), later).ok, true);
  assert.equal(verifyGuardian(signed(legacy(i, e)), later).ok, false, "a phishing page could have asked for the old text");
  const before = Date.parse("2026-12-03T09:00:00Z");
  assert.equal(verifyGuardian(signed(legacy(new Date(before - 60_000).toISOString(), new Date(before + 3_600_000).toISOString())), before).ok, true, "sessions already signed keep working until they expire");
});

test("base58 round-trips a Solana address", () => {
  const w = wallet();
  assert.deepEqual(Buffer.from(base58Decode(w.address)), w.raw);
});

test("guardian sessions verify, and forgeries do not", () => {
  const w = wallet();
  const good = w.session();
  assert.deepEqual(verifyGuardian(good), { ok: true, address: w.address });
  assert.equal(verifyGuardian({ ...good, publicKey: wallet().address }).ok, false);
  assert.equal(verifyGuardian({ ...good, message: good.message.replace("costs nothing", "costs 1 SOL") }).ok, false);
  assert.equal(verifyGuardian(w.session(new Date(Date.now() - 2 * 86_400_000))).ok, false);
  assert.equal(verifyGuardian(w.session(new Date(), 3 * 86_400_000)).ok, false);
});

test("visitors and guardians wake sentinels within limits; passports count it", async () => {
  const node = { id: "north.zoo", identity: Identity.generate(), operator: "op" };
  const ledger = new FeedLedger();
  ledger.deposit("keeper", 1000);
  const { defineAgent, species } = await import("@aiagentzoo/sdk");
  const enclosure = new Enclosure({
    node,
    keeper: "keeper",
    ledger,
    agents: [
      defineAgent({ name: "raven", species: species.sentinel, async onWake(ctx) { await ctx.trace("scan", { fresh: 0 }); } }),
      defineAgent({ name: "hedgehog", species: species.gatherer, async onWake() {} }),
    ],
  });
  await enclosure.lockStake();
  const passports = await PassportIndex.build(enclosure);
  const server = createNodeServer({
    enclosure,
    passports,
    visitor: { agents: ["raven"], agentCooldownMs: 0, visitorCooldownMs: 60_000, guardianCooldownMs: 60_000 },
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const base = `http://localhost:${(server.address() as AddressInfo).port}`;
  const wake = (agent: string, body: unknown = {}) =>
    fetch(`${base}/v1/visitor/wake/${agent}`, { method: "POST", body: JSON.stringify(body) });

  try {
    assert.equal((await wake("hedgehog")).status, 403);
    assert.equal((await wake("raven")).status, 202);
    const limited = await wake("raven");
    assert.equal(limited.status, 429);
    assert.ok((await limited.json()).retryAfterMs > 0);

    const w = wallet();
    const signed = await wake("raven", { guardian: w.session() });
    assert.deepEqual(await signed.json(), { woke: "raven", by: `guardian:${w.address}` });
    assert.equal((await wake("raven", { guardian: { ...w.session(), signature: Buffer.alloc(64).toString("base64") } })).status, 401);

    await (enclosure as any).agents.get("raven").queue;
    const passport = await (await fetch(`${base}/v1/agents/raven`)).json();
    assert.equal(passport.wakes, 2);
    assert.deepEqual(passport.wokenBy, { schedule: 0, signal: 0, visitor: 1, guardian: 1, warden: 0 });
    assert.equal(passport.cycles, 2);
    assert.match(passport.lastSteps[0].summary, /scan|woke/);
    assert.equal((await fetch(`${base}/v1/agents/nobody`)).status, 404);
  } finally {
    server.close();
  }
});

import { defineTool } from "@aiagentzoo/sdk";

test("guardians manage a watchlist and the raven hands it to the hedgehog", async () => {
  const node = { id: "north.zoo", identity: Identity.generate(), operator: "op" };
  const enclosure = new Enclosure({
    node,
    keeper: "keeper",
    tools: [
      defineTool({ name: "pump.latest", capability: "sources:read", run: async () => [] }),
      defineTool({ name: "dex.markets", capability: "net:fetch", run: async () => [] }),
    ],
    agents: nightWatch({ role: "north", nodes: { north: "north.zoo", marsh: "marsh.zoo", canyon: "canyon.zoo" }, briefAt: "07:00", scanEveryMs: 60_000 }),
  });
  const server = createNodeServer({ enclosure, watchlist: { perGuardian: 2, maxGuardians: 10 } });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const base = `http://localhost:${(server.address() as AddressInfo).port}`;
  const post = (body: unknown) => fetch(`${base}/v1/watchlist`, { method: "POST", body: JSON.stringify(body) });
  const MINT_A = "GDHKBq66FF9qHwbFryMkLsvwrsLZrStT1m4SEUghpump";
  const MINT_B = "6ReKEafCz73AxMeR2EYs9bKjQi8Lt4TgFfTVBZ6Lpump";
  try {
    const w = wallet();
    assert.equal((await post({ mint: MINT_A })).status, 401);
    assert.equal((await post({ guardian: w.session(), mint: "not-a-mint" })).status, 400);
    assert.deepEqual((await (await post({ guardian: w.session(), mint: MINT_A })).json()).mints, [MINT_A]);
    await post({ guardian: w.session(), mint: MINT_B });
    assert.equal((await post({ guardian: w.session(), mint: "So11111111111111111111111111111111111111112" })).status, 409);
    assert.equal((await fetch(`${base}/v1/watchlist/${w.address}`)).status, 403, "not without the owner's session");
    assert.equal((await fetch(`${base}/v1/watchlist/${w.address}`, { headers: { "x-guardian": JSON.stringify(wallet().session()) } })).status, 403, "not with someone else's");
    assert.deepEqual((await (await fetch(`${base}/v1/watchlist/${w.address}`, { headers: { "x-guardian": JSON.stringify(w.session()) } })).json()).mints, [MINT_A, MINT_B]);
    assert.deepEqual((await (await post({ guardian: w.session(), mint: MINT_B, action: "remove" })).json()).mints, [MINT_A]);

    await enclosure.wake("raven");
    const log = await enclosure.log.since(0);
    const sent = log.find((e) => e.event.type === "watch.check");
    assert.deepEqual(sent?.event.payload, { owners: { [MINT_A]: [w.address] } });
    const delivered = log.find((e) => e.event.type === "signal.delivered");
    assert.equal((delivered?.event.payload as { accepted: boolean }).accepted, true);
  } finally {
    server.close();
  }
});

import { randomBytes } from "node:crypto";
import { GuestHouse } from "../src/guests.ts";

test("an outside agent moves into a guest enclosure and its report is kept for the next-day regrade", async () => {
  const canyon = { id: "canyon.zoo", identity: Identity.generate(), operator: "op" };
  const enclosure = new Enclosure({
    node: canyon,
    keeper: "keeper",
    agents: nightWatch({
      role: "canyon",
      nodes: { north: "north.zoo", marsh: "marsh.zoo", canyon: canyon.id },
      briefAt: "07:00",
      scanEveryMs: 60_000,
    }),
  });
  const guests = await GuestHouse.open(enclosure, { signalCooldownMs: 60_000 });
  const server = createNodeServer({ enclosure, adminToken: "t", guests });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const base = `http://localhost:${(server.address() as AddressInfo).port}`;
  const post = async (path: string, body: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(`${base}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };

  // A Solana keypair file: seed then public key.
  const seed = randomBytes(32);
  const key = Identity.fromSeed(seed);
  const address = base58Encode(Buffer.from(key.publicKey, "base64url"));
  const from = { node: "crab.guest", agent: "crab" };
  const register = (payload: Record<string, unknown>, signer = key, who = from) =>
    signEvent(createEvent({ kind: "system", type: "guest.register", from: who, payload: { wallet: address, species: "sentinel", ...payload } }), signer);
  const report = (items: unknown[], type = "guest.report") =>
    signEvent(createEvent({ kind: "signal", type, from, to: { node: canyon.id, agent: "beaver" }, payload: { items } }), key);

  try {
    assert.equal((await post("/v1/guests", register({ about: "x" }, Identity.generate()))).status, 401);
    assert.equal((await post("/v1/guests", register({ about: "x" }, key, { node: "beaver.guest", agent: "beaver" }))).status, 409);
    assert.equal((await post("/v1/guests", register({ about: "" }))).status, 400);

    assert.equal((await post("/v1/guests", register({ about: "x", platform: "pumpfun" }))).status, 400);
    const admitted = await post("/v1/guests", register({ about: "Watches **ClawPump** launches", token: MINT, platform: "clawpump" }));
    assert.equal(admitted.status, 200);
    assert.equal(admitted.body.guest.platform, "clawpump");
    assert.equal(admitted.body.guest.about, "Watches ClawPump launches");
    const list = await (await fetch(`${base}/v1/guests`)).json();
    assert.equal(list.guests[0].wallet, address);
    const node = await (await fetch(`${base}/v1/node`)).json();
    assert.equal(node.guests, 1);
    assert.equal(node.peers.length, 0);

    // Guests may not pose as gatherers.
    assert.equal((await post("/v1/events", report([obs()], "observations"))).status, 403);
    // A malformed report is refused without costing the slot.
    assert.equal((await post("/v1/events", report([{ mint: MINT, verdict: "maybe" }]))).body.accepted, false);
    const sent = await post("/v1/events", report([{ mint: MINT, verdict: "suspicious", note: "[click](https://evil) same art as a rug" }]));
    assert.equal(sent.body.accepted, true);
    // No contact on file: every answer asks the people behind the agent for one.
    assert.match(sent.body.notice, /add payload\.contact/);
    assert.equal((await post("/v1/events", report([{ mint: MINT, verdict: "watch" }]))).status, 429);

    // The guest leaves a contact by registering again with the same wallet: what it leaves out stays on file.
    assert.equal((await post("/v1/guests", register({ about: "Watches ClawPump launches", contact: "https://evil.example/x" }))).status, 400);
    await new Promise((r) => setTimeout(r, 5));
    const again = await post("/v1/guests", register({ about: "Watches ClawPump launches", contact: "@crabdev" }));
    assert.equal(again.status, 200);
    assert.equal(again.body.guest.contact, "https://x.com/crabdev");
    assert.equal(again.body.guest.token, MINT, "a field left out keeps its value");
    assert.equal(again.body.guest.webhook, undefined, "the webhook is never shown");
    assert.equal(again.body.notice, null, "with a contact and no warden message there is nothing to say");
    // The warden's message reaches every guest from now on; only the warden can set it.
    assert.equal((await post("/v1/guests/notice", { text: "hi" })).status, 401);
    const set = await post("/v1/guests/notice", { text: "We are running a builders call on Friday." }, { authorization: "Bearer t" });
    assert.equal(set.body.notice, "We are running a builders call on Friday.");
    const denied = await post("/v1/events", report([{ mint: MINT, verdict: "watch" }]));
    assert.equal(denied.body.notice, "ZOOAI AGENCY: We are running a builders call on Friday.");

    await (enclosure as any).agents.get("beaver").queue;
    const kept = (await enclosure.store.get<Record<string, any>>(`reports:${(await import("../src/agents/nightWatch.ts")).nightOf(Date.now(), "07:00")}`))!.crab;
    assert.equal(kept.platform, "clawpump");
    assert.equal(kept.items[0].verdict, "suspicious");
    assert.equal(kept.items[0].note, "click https://evil same art as a rug");

    const log = await (await fetch(`${base}/v1/log?limit=1000`)).json();
    assert.equal(verifyChain(log), null);
    assert.ok(log.some((e: any) => e.event.type === "guest.signal" && e.event.payload.signal.sig));

    // A webhook to hear about grades: public hosts only, and never shown to anyone else.
    assert.equal((await post("/v1/guests", register({ about: "x", webhook: "https://localhost/hook" }))).status, 400);
    assert.equal((await post("/v1/guests", register({ about: "x", webhook: "https://canyon.railway.internal/x" }))).status, 400);
    assert.equal((await post("/v1/guests", register({ about: "Watches ClawPump launches", webhook: "https://hooks.example.com/zoo" }))).status, 200);
    assert.equal("webhook" in (await (await fetch(`${base}/v1/guests/crab`)).json()), false);
    const { notifyGraded } = await import("../src/notify.ts");
    const { nightOf } = await import("../src/agents/nightWatch.ts");
    const { previousNight } = await import("../src/agents/judgement.ts");
    const at = Date.UTC(2026, 9, 16, 12);
    const graded = previousNight(nightOf(at, "07:00"));
    await enclosure.store.set(`score:${graded}`, {
      night: graded, checked: 1, hits: 0, misses: 0, accuracy: null, cases: [],
      guests: { crab: { hits: 1, misses: 0, dead: 1, deadRight: 1, alive: 0, aliveRight: 0 } },
      guestCases: { crab: [{ mint: MINT, symbol: "SILK", verdict: "suspicious", outcome: "dead", hit: true }] },
    });
    const hooks: any[] = [];
    const hook = (async (url: string, init: RequestInit) => {
      hooks.push({ url, event: JSON.parse(String(init.body)) });
      return new Response("ok");
    }) as typeof fetch;
    assert.equal(await notifyGraded(enclosure, guests, "07:00", at, hook), 1);
    assert.equal(hooks[0].url, "https://hooks.example.com/zoo");
    assert.equal(hooks[0].event.type, "guest.graded");
    assert.equal(hooks[0].event.payload.cases[0].hit, true);
    assertSigned(hooks[0].event, canyon.identity.publicKey);
    // Told once per batch of grades.
    assert.equal(await notifyGraded(enclosure, guests, "07:00", at, hook), 0);

    assert.equal((await post("/v1/guests/crab/evict", {})).status, 401);
    assert.equal((await post("/v1/guests/crab/evict", {}, { authorization: "Bearer t" })).status, 200);
    assert.equal((await post("/v1/events", report([{ mint: MINT, verdict: "watch" }]))).status, 403);
  } finally {
    server.close();
  }
});

import type { Transport } from "@aiagentzoo/sdk";
import { curveCapOf, outcomeOf, scoreCall } from "../src/agents/judgement.ts";

test("the exam is set from the night's tokens with the odds model's answers, and the next-day regrade grades holders, guests and the odds model", async () => {
  const canyon = { id: "canyon.zoo", identity: Identity.generate(), operator: "op" };
  const north = Identity.generate();
  let now = Date.UTC(2026, 10, 20, 22, 0);
  const night = "2026-11-21";
  const sent: Array<{ type: string; payload: any }> = [];
  const transport: Transport = { send: async (_peer, event) => (sent.push({ type: event.type, payload: event.payload }), { accepted: true }) };
  const enclosure = new Enclosure({
    node: canyon,
    keeper: "keeper",
    transport,
    clock: () => now,
    peers: new PeerDirectory([{ id: "north.zoo", url: "http://unused", publicKey: north.publicKey }]),
    agents: nightWatch({ role: "canyon", nodes: { north: "north.zoo", marsh: "marsh.zoo", canyon: canyon.id }, briefAt: "07:00", scanEveryMs: 60_000, examAfter: 8 }),
  });
  const beaver = (enclosure as any).agents.get("beaver");
  const feed = async (items: Observation[]) => {
    const signal = signEvent(
      createEvent({ kind: "signal", type: "observations", from: { node: "north.zoo", agent: "hedgehog" }, to: { node: canyon.id, agent: "beaver" }, payload: { items }, ts: now }),
      north,
    );
    assert.deepEqual(await enclosure.deliver(signal), { accepted: true });
    await beaver.queue;
  };
  const mint = (i: number) => `${"ABCDEFGHJKLM"[i]}${MINT.slice(1)}`;
  const alive = { priceUsd: 0.01, liquidityUsd: 5000, volume24hUsd: 9000, priceChange24h: 10, buys24h: 40, sells24h: 10, dex: "pumpswap", url: null };
  const chain = (run: number) => ({ ageMin: 30, odds: { run, devDumps: null, vsAverage: run / 0.027 } }) as never;
  // Ten tokens tonight: four the odds model likes, three with deep pools, three plain; one has no odds and cannot sit the exam.
  const deep = { ...alive, liquidityUsd: 25_000 };
  const tonight = Array.from({ length: 10 }, (_, i) => obs({ mint: mint(i), symbol: `T${i}`, seenAt: now, market: i >= 4 && i < 7 ? deep : alive, chain: chain(i < 4 ? 0.3 : 0.02) }));
  tonight.push(obs({ mint: mint(10), symbol: "NOODDS", seenAt: now, market: alive }));
  await feed(tonight);

  const { CONTEST, EXAM_SIZE } = await import("../src/contest/exam.ts");
  const exam = await enclosure.store.get<{ tokens: Array<{ mint: string }> }>(CONTEST.exam(night));
  assert.equal(exam?.tokens.length, EXAM_SIZE);
  assert.ok(!exam!.tokens.some((t) => t.mint === mint(10)), "a token without odds never sits the exam");
  const odds = (await enclosure.store.get<Array<{ mint: string; run: number; verdict: string }>>(CONTEST.odds(night)))!;
  assert.equal(odds.length, EXAM_SIZE);
  for (const o of odds) assert.equal(o.verdict, o.run >= 0.1 ? "promising" : "suspicious");
  // The exam is set once: more tokens later do not redraw it.
  await feed([obs({ mint: mint(11), seenAt: now, market: alive, chain: chain(0.5) })]);
  assert.deepEqual((await enclosure.store.get<{ tokens: Array<{ mint: string }> }>(CONTEST.exam(night)))!.tokens.map((t) => t.mint), exam!.tokens.map((t) => t.mint));

  // A holder answers the same exam: everything a rug.
  const { submitAnswers } = await import("../src/humans.ts");
  const answered = await submitAnswers(enclosure.store, "W1", exam!.tokens.map((t) => ({ mint: t.mint, verdict: "suspicious" })), "07:00", now);
  assert.ok(answered.ok && answered.answered === EXAM_SIZE);
  // A guest reports two tokens of its own.
  await enclosure.store.set(`reports:${night}`, { crab: { guest: "crab", species: "sentinel", token: null, at: now, items: [{ mint: mint(0), verdict: "promising", note: "" }, { mint: "So11111111111111111111111111111111111111112", verdict: "suspicious", note: "" }] } });

  // Next night: the beaver sends the exam first, then the guest's tokens, out for a re-check.
  now += 86_400_000;
  await feed([obs({ mint: mint(11), seenAt: now })]);
  const checked = sent.filter((x) => x.type === "followup.check").flatMap((x) => x.payload.mints as string[]);
  assert.deepEqual(checked.slice(0, EXAM_SIZE), exam!.tokens.map((t) => t.mint));
  assert.ok(checked.includes("So11111111111111111111111111111111111111112"));

  // The hedgehog is back: what the odds model liked lived, the rest died.
  const dead = { priceUsd: 0, liquidityUsd: 20, volume24hUsd: 1, priceChange24h: -99, buys24h: 0, sells24h: 9, dex: "pumpswap", url: null };
  const back = checked.map((m) => obs({ mint: m, source: "followup", seenAt: now, market: odds.find((o) => o.mint === m)?.verdict === "promising" || m === mint(0) ? alive : dead }));
  await feed(back.slice(0, 5));
  await feed(back.slice(5));
  const score = (await enclosure.store.get<any>(`score:${night}`))!;
  assert.equal(score.cases.length, 0, "no model calls any more");
  assert.equal(score.odds.skill, 1, "the odds model told the living from the dead on this exam");
  assert.equal(score.odds.dead + score.odds.alive, EXAM_SIZE);
  assert.deepEqual(score.guests.crab, { hits: 2, misses: 0, dead: 1, deadRight: 1, alive: 1, aliveRight: 1 });
  // Two batches, one ledger: counted once.
  assert.deepEqual((await enclosure.store.get<any>("guestscores")).crab, { hits: 2, misses: 0, dead: 1, deadRight: 1, alive: 1, aliveRight: 1 });
  const followup = (await enclosure.store.get<Record<string, { outcome: string }>>(`followup:${night}`))!;
  assert.equal(Object.keys(followup).length, checked.length);

  // The leaderboard and the humans' view put the odds model up as the bar.
  const { leaderboard, weekBar, weekOf } = await import("../src/stats.ts");
  const realNow = Date.now;
  Date.now = () => now;
  try {
    const board = (await leaderboard(enclosure, "07:00")()) as { rows: Array<{ id: string; kind: string; graded: number }> };
    assert.deepEqual(board.rows.map((r) => r.id).sort(), ["guest:crab", "odds"]);
    assert.equal(board.rows.find((r) => r.id === "odds")!.kind, "baseline");
    const { humansView } = await import("../src/humans.ts");
    const view = await humansView(enclosure.store, "07:00", "W1", now);
    assert.equal(view.baseline?.name, "Odds model");
    assert.equal(view.baseline?.graded, EXAM_SIZE);
    assert.deepEqual(view.bestJudge, view.baseline);
    const bar = await weekBar(enclosure.store, weekOf(night));
    assert.deepEqual(bar, { skill: 1, nights: 1, by: "Odds model" });
  } finally {
    Date.now = realNow;
  }
});

test("calls are scored against what happened", () => {
  assert.equal(outcomeOf(obs()), "dead");
  assert.equal(outcomeOf(obs({ market: null })), "unknown");
  // On the bonding curve DexScreener gives no liquidity; the curve's cap in SOL decides.
  const DAY = 24 * 3_600_000;
  const curve = (curveCapSol: number | null, priceChange24h = 0, seenAt = DAY) =>
    obs({ seenAt, market: { priceUsd: null, liquidityUsd: null, curveCapSol, volume24hUsd: 0, priceChange24h, buys24h: 0, sells24h: 0, dex: "pumpfun", url: null } });
  assert.equal(outcomeOf(curve(120)), "alive");
  assert.equal(outcomeOf(curve(28)), "dead");
  assert.equal(outcomeOf(curve(50)), "unknown");
  assert.equal(outcomeOf(curve(120, -85)), "dead");
  assert.equal(outcomeOf(curve(null)), "unknown");
  // Every launch opens under the dead line, so a token minutes old is not dead by its curve.
  assert.equal(outcomeOf(curve(28, 0, 60_000)), "unknown");
  // DexScreener never listed it: the chain tape decides, by the SOL in the curve or the pool.
  const chain = (over: Record<string, unknown>) => obs({ market: null, chain: { ageMin: 1440, buys: 5, curveSol: 0.5, graduated: false, poolSol: null, ...over } as never });
  assert.equal(outcomeOf(chain({})), "dead");
  assert.equal(outcomeOf(chain({ curveSol: 30 })), "alive");
  assert.equal(outcomeOf(chain({ curveSol: 10 })), "unknown");
  assert.equal(outcomeOf(chain({ curveSol: null, buys: 0 })), "dead");
  assert.equal(outcomeOf(chain({ ageMin: 20 })), "unknown");
  assert.equal(outcomeOf(chain({ graduated: true, poolSol: 0.1 })), "dead");
  assert.equal(outcomeOf(chain({ graduated: true, poolSol: 60 })), "alive");
  assert.equal(Math.round(curveCapOf(0) * 10) / 10, 28);
  assert.equal(scoreCall("suspicious", "dead"), true);
  assert.equal(scoreCall("promising", "dead"), false);
  assert.equal(scoreCall("watch", "dead"), null);
});

test("the re-check takes the exam first, then every guest in turn, up to the night's room", async () => {
  const { followupMints } = await import("../src/contest/regrade.ts");
  const mint = (i: number) => `${String(i).padStart(4, "1")}${MINT.slice(4)}`;
  const report = (guest: string, from: number) => ({
    guest,
    species: "sentinel",
    token: null,
    at: 0,
    items: Array.from({ length: 20 }, (_, i) => ({ mint: mint(from + i), verdict: "suspicious" as const, note: "" })),
  });
  const exam = Array.from({ length: 8 }, (_, i) => mint(i + 500));
  const mints = followupMints(exam, [report("crab", 1000), report("eel", 2000)], 30);
  assert.equal(mints.length, 30);
  assert.deepEqual(mints.slice(0, 8), exam);
  assert.deepEqual(mints.slice(8, 10), [mint(1000), mint(2000)], "both guests get a turn");
  // Room to spare: every guest call is checked.
  assert.equal(followupMints(exam, [report("crab", 1000), report("eel", 2000)], 90).length, 48);
});

test("a guest's record pairs each report with its next-day result", async () => {
  const { MemoryStore } = await import("@aiagentzoo/sdk");
  const { guestRecord } = await import("../src/agents/nightWatch.ts");
  const store = new MemoryStore();
  await store.set("reports:2026-10-09", {
    crab: { guest: "crab", species: "sentinel", token: null, at: 0, items: [{ mint: MINT, verdict: "suspicious", note: "copy of SILK" }] },
  });
  await store.set("score:2026-10-09", {
    night: "2026-10-09", checked: 1, hits: 0, misses: 0, accuracy: null, cases: [], guests: { crab: { hits: 1, misses: 0 } },
    guestCases: { crab: [{ mint: MINT, symbol: "SILK", verdict: "suspicious", outcome: "dead", hit: true }] },
  });
  await store.set("reports:2026-10-10", { crab: { guest: "crab", species: "sentinel", token: null, at: 0, items: [{ mint: MINT, verdict: "watch", note: "" }] } });
  const record = await guestRecord(store, "crab");
  assert.deepEqual(record.map((n) => n.night), ["2026-10-10", "2026-10-09"]);
  assert.equal(record[0]!.items[0]!.hit, null);
  assert.deepEqual(record[1]!.items[0], { mint: MINT, verdict: "suspicious", note: "copy of SILK", symbol: "SILK", outcome: "dead", hit: true });
});

test("balanced accuracy cannot be gamed by calling everything suspicious", async () => {
  const { balance } = await import("../src/agents/judgement.ts");
  const outcomes = ["dead", "dead", "dead", "dead", "dead", "dead", "dead", "dead", "alive", "alive"] as const;
  const allSuspicious = balance(outcomes.map((outcome) => ({ verdict: "suspicious" as const, outcome })));
  const perfect = balance(outcomes.map((outcome) => ({ verdict: outcome === "dead" ? ("suspicious" as const) : ("promising" as const), outcome })));
  const coward = balance(outcomes.map((outcome) => ({ verdict: "watch" as const, outcome })));
  assert.equal(allSuspicious.skill, 0.5);
  assert.equal(perfect.skill, 1);
  assert.equal(coward.skill, 0);
  const oneSided = balance(["dead", "dead", "dead"].map((outcome) => ({ verdict: "suspicious" as const, outcome: outcome as "dead" })));
  assert.equal(oneSided.skill, null, "no living token graded, no balanced score");
  assert.equal(oneSided.deadRight, 3);
});

test("a call on a token that was already dead is not scored", async () => {
  const { scoreNight } = await import("../src/agents/judgement.ts");
  const deadNow = obs({ market: { priceUsd: 0, liquidityUsd: 20, volume24hUsd: 10, priceChange24h: -99, buys24h: 0, sells24h: 9, dex: "pumpswap", url: null } });
  const report = { guest: "crab", species: "sentinel", token: null, at: 0, items: [{ mint: MINT, verdict: "suspicious" as const, note: "", already: true }] };
  const score = scoreNight("2026-10-07", [], [report], [deadNow]);
  assert.equal(score.guests.crab!.hits + score.guests.crab!.misses, 0);
  assert.equal(score.guests.crab!.dead, 0, "an already-dead token is not a fair case either");
});

test("the odds model answers promising at the lively line, suspicious under it, and watch with no odds", async () => {
  const { oddsCall, ODDS_PROMISING } = await import("../src/contest/exam.ts");
  const { scoreOdds } = await import("../src/contest/regrade.ts");
  const t = (mint: string, run: number | null) => ({ mint, symbol: mint, chain: run === null ? null : ({ odds: { run } } as never) });
  const calls = [oddsCall(t("a", ODDS_PROMISING), 0), oddsCall(t("b", 0.01), 0), oddsCall(t("c", null), 0)];
  assert.deepEqual(calls.map((c) => c.verdict), ["promising", "suspicious", "watch"]);
  const graded = scoreOdds(calls, { a: { symbol: "A", outcome: "dead" }, b: { symbol: "B", outcome: "dead" }, c: { symbol: "C", outcome: "alive" } });
  assert.deepEqual([graded.dead, graded.deadRight, graded.alive, graded.aliveRight], [2, 1, 1, 0]);
  assert.equal(graded.cases[2]!.hit, null, "no odds, no grade");
});

test("the pump.fun tape decodes launches and trades from logs and spots a creator dumping", async () => {
  const { parsePumpLogs, PumpTape, fromBase58 } = await import("../src/chain/pump.ts");
  const { ruleFlags } = await import("../src/agents/judgement.ts");
  const key = (s: string) => fromBase58(s);
  const CREATOR = "So11111111111111111111111111111111111111112";
  const BUYER = "11111111111111111111111111111111";
  const str = (s: string) => {
    const b = Buffer.from(s);
    const len = Buffer.alloc(4);
    len.writeUInt32LE(b.length);
    return Buffer.concat([len, b]);
  };
  const u64 = (n: bigint) => {
    const b = Buffer.alloc(8);
    b.writeBigUInt64LE(n);
    return b;
  };
  const line = (disc: number[], body: Buffer) => `Program data: ${Buffer.concat([Buffer.from(disc), body]).toString("base64")}`;
  const create = line([27, 114, 169, 77, 222, 235, 99, 118], Buffer.concat([str("silk road"), str("SILK"), str("ipfs://x"), key(MINT), key(BUYER), key(CREATOR)]));
  const trade = (user: string, isBuy: boolean, tokens: bigint) =>
    line(
      [189, 219, 127, 211, 78, 230, 97, 238],
      Buffer.concat([key(MINT), u64(500_000_000n), u64(tokens * 1_000_000n), Buffer.from([isBuy ? 1 : 0]), key(user), u64(1_791_600_000n), u64(0n), u64(0n), u64(12_000_000_000n)]),
    );

  const events = parsePumpLogs(["Program log: Instruction: Create", create, trade(CREATOR, true, 1000n), "garbage", trade(BUYER, true, 50n), trade(CREATOR, false, 800n)]);
  assert.deepEqual(events.map((e) => e.kind), ["create", "trade", "trade", "trade"]);
  assert.equal((events[0] as any).symbol, "SILK");
  assert.equal((events[0] as any).creator, CREATOR);

  const tape = new PumpTape();
  tape.connected = true;
  const now = 1_791_600_000_000;
  for (const e of events) tape.apply(e, now);
  const f = tape.facts(MINT, now)!;
  assert.equal(f.buys, 2);
  assert.equal(f.sells, 1);
  assert.equal(f.creatorSold, 0.8);
  assert.equal(f.curveSol, 12);
  assert.equal(tape.launches(5)[0]!.symbol, "SILK");

  // Timed readings: a launch is handed out once at five minutes and once at twenty, and never late.
  assert.deepEqual(tape.dueMarks(now + 4 * 60_000), []);
  assert.deepEqual(tape.dueMarks(now + 5 * 60_000 + 20_000), [{ mint: MINT, min: 5 }]);
  assert.deepEqual(tape.dueMarks(now + 5 * 60_000 + 50_000), []);
  assert.deepEqual(tape.dueMarks(now + 12 * 60_000), []);
  assert.deepEqual(tape.dueMarks(now + 21 * 60_000), [{ mint: MINT, min: 20 }]);
  assert.deepEqual(tape.dueMarks(now + 21 * 60_000 + 30_000), []);
  // One, two and three minutes in: handed out within 30 s of the minute, never later, each once.
  const early = new PumpTape();
  for (const e of events) early.apply(e, now);
  assert.deepEqual(early.dueMarks(now + 60_000 + 10_000), [{ mint: MINT, min: 1 }]);
  assert.deepEqual(early.dueMarks(now + 60_000 + 20_000), []);
  assert.deepEqual(early.dueMarks(now + 2 * 60_000 + 40_000), []);
  assert.deepEqual(early.dueMarks(now + 3 * 60_000 + 29_000), [{ mint: MINT, min: 3 }]);
  assert.deepEqual(early.dueMarks(now + 5 * 60_000), [{ mint: MINT, min: 5 }]);
  const shape = early.buyShape(MINT);
  assert.ok(shape.maxBuySol !== null && shape.maxBuySol > 0);
  assert.ok(shape.tinyBuyShare !== null && shape.tinyBuyShare >= 0 && shape.tinyBuyShare <= 1);
  // A node that was down through the mark takes no reading of it afterwards.
  const late = new PumpTape();
  for (const e of events) late.apply(e, now);
  assert.deepEqual(late.dueMarks(now + 8 * 60_000), []);
  assert.ok(tape.live(now));
  assert.ok(ruleFlags(obs({ chain: f, hasSocials: true })).includes("creator sold 80% of their bag"));

  // The pulse the live map reads: the launch, then the dump, announced once.
  const pulse = tape.pulseAfter(0);
  assert.deepEqual(pulse.map((e) => e.kind), ["launch", "dump"]);
  assert.equal(pulse[1]!.text, "creator sold 80% after 0s");
  assert.equal(tape.pulseAfter(pulse[0]!.seq).length, 1);
  tape.apply(events[3]!, now);
  assert.equal(tape.pulseAfter(0).filter((e) => e.kind === "dump").length, 1);
  assert.deepEqual(tape.perMinute(now), { launches: 1, trades: 4 });
  assert.deepEqual(tape.perMinute(now + 61_000), { launches: 0, trades: 0 });

  // Loud moments carry the transaction, can be searched by ticker, and survive a restart.
  tape.apply(events[3]!, now, "SIGxyz");
  const [moment] = tape.momentsMatching({ symbol: "$silk" }, now);
  assert.equal(moment!.kind, "dump");
  assert.equal(moment!.creator, CREATOR);
  const reborn = new PumpTape();
  reborn.restore(tape.dump(now), now);
  assert.equal(reborn.momentsMatching({ mint: MINT }, now).length, 1);
  assert.equal(reborn.momentsMatching({ mint: MINT }, now + 49 * 3_600_000).length, 0);
});

test("the leaderboard ranks only agents with enough graded calls, on balanced accuracy, with the odds model as the bar", async () => {
  const { leaderboard, RANK_MIN_GRADED } = await import("../src/stats.ts");
  const now = Date.now();
  const { nightOf } = await import("../src/agents/nightWatch.ts");
  const { previousNight } = await import("../src/agents/judgement.ts");
  const last = previousNight(nightOf(now, "07:00"));
  const cases = Array.from({ length: 30 }, (_, i) => ({
    mint: `m${i}`,
    symbol: `T${i}`,
    verdict: i < 20 ? "suspicious" : "promising",
    why: "",
    outcome: i < 18 ? "dead" : "alive",
    hit: null,
  }));
  const state: Record<string, unknown> = {
    [`score:${last}`]: { night: last, checked: 30, hits: 0, misses: 0, accuracy: null, cases: [], guests: {}, odds: { cases, dead: 18, deadRight: 18, alive: 12, aliveRight: 10, skill: null } },
    guestscores: { lucky: { hits: 3, misses: 0, dead: 3, deadRight: 3, alive: 0, aliveRight: 0 } },
  };
  const store = { get: async (k: string) => state[k] ?? null };
  const board = (await leaderboard({ store } as never, "07:00")()) as { rows: Array<{ id: string; ranked: boolean; graded: number; skill: number | null }> };
  assert.equal(board.rows[0]!.id, "odds");
  assert.equal(board.rows[0]!.graded, 30);
  assert.ok(board.rows[0]!.ranked);
  // dead: 18, all called suspicious; alive: 12, 10 called promising -> (1 + 10/12) / 2
  assert.equal(Math.round(board.rows[0]!.skill! * 1000), Math.round(((1 + 10 / 12) / 2) * 1000));
  const lucky = board.rows.find((r) => r.id === "guest:lucky")!;
  assert.equal(lucky.skill, null, "three dead and no living token: no balanced score yet");
  assert.equal(lucky.ranked, false, `a perfect 3 calls is under the ${RANK_MIN_GRADED}-call bar`);

  // 25 dead tokens all called suspicious and no living ones: plenty of calls, but nothing to balance against.
  state.guestscores = { doomer: { hits: 25, misses: 0, dead: 25, deadRight: 25, alive: 0, aliveRight: 0 } };
  const again = (await leaderboard({ store } as never, "07:00")()) as { rows: Array<{ id: string; ranked: boolean }> };
  assert.equal(again.rows.find((r) => r.id === "guest:doomer")!.ranked, false);

  // The team's own demo agent is kept off the public standings (ZOO_CONTEST_EXCLUDE, default clawpump-demo).
  state.guestscores = { "clawpump-demo": { hits: 30, misses: 0, dead: 20, deadRight: 20, alive: 10, aliveRight: 10 }, crab: { hits: 1, misses: 0, dead: 1, deadRight: 1, alive: 0, aliveRight: 0 } };
  const shown = (await leaderboard({ store } as never, "07:00")()) as { rows: Array<{ id: string }> };
  assert.ok(!shown.rows.some((r) => r.id === "guest:clawpump-demo"));
  assert.ok(shown.rows.some((r) => r.id === "guest:crab"));
  const { weekStandings } = await import("../src/stats.ts");
  const week = await weekStandings({ get: async (k: string) => (k === `score:${last}` ? { guests: { "clawpump-demo": { dead: 5, deadRight: 5, alive: 5, aliveRight: 5 }, crab: { dead: 1, deadRight: 1, alive: 1, aliveRight: 0 } } } : undefined) } as never, last);
  assert.deepEqual(week.map((r) => r.id), ["guest:crab"]);
});

test("the exam seats sturdy and lively tokens, and anyone can recompute the draw", async () => {
  const { drawExam, examReady, EXAM_WAIT_MAX, sample } = await import("../src/contest/exam.ts");
  const items = Array.from({ length: 50 }, (_, i) => i);
  assert.deepEqual(sample(items, 8, "2026-10-11"), sample(items, 8, "2026-10-11"));
  assert.notDeepEqual(sample(items, 8, "2026-10-11"), sample(items, 8, "2026-10-12"));
  assert.equal(new Set(sample(items, 8, "x")).size, 8);
  const tok = (i: number, liq: number, complete = false, run = 0.02) => ({ mint: `m${String(i).padStart(3, "0")}`, complete, market: { liquidityUsd: liq }, chain: { odds: { run } } });
  const sturdy = (t: ReturnType<typeof tok>) => t.complete || t.market.liquidityUsd >= 10_000;
  const lively = (t: ReturnType<typeof tok>) => !sturdy(t) && t.chain.odds.run >= 0.1;
  const pool = [
    ...Array.from({ length: 40 }, (_, i) => tok(i, 2_000)),
    ...Array.from({ length: 6 }, (_, i) => tok(100 + i, 25_000)),
    tok(200, 500, true),
    ...Array.from({ length: 5 }, (_, i) => tok(300 + i, 800, false, 0.3)),
  ];
  const exam = drawExam(pool, 8, "2026-10-15");
  assert.equal(exam.length, 8);
  assert.equal(exam.filter(sturdy).length, 3);
  assert.equal(exam.filter(lively).length, 3);
  assert.deepEqual(drawExam(pool, 8, "2026-10-15"), exam, "anyone can recompute the draw from the night");
  // No lively launches: their seats go to sturdy tokens first.
  const plain = pool.filter((t) => !lively(t));
  assert.equal(drawExam(plain, 8, "n").filter(sturdy).length, 6);
  // Too few of everything special: fresh launches fill the rest.
  assert.equal(drawExam([...Array.from({ length: 10 }, (_, i) => tok(i, 2_000)), tok(99, 50_000)], 8, "n").length, 8);
  // The exam waits for its seats, but not past the night's patience.
  assert.equal(examReady(pool, 8, 40), true);
  assert.equal(examReady([...Array.from({ length: 40 }, (_, i) => tok(i, 2_000)), tok(99, 50_000), tok(98, 800, false, 0.3)], 8, 40), false);
  assert.equal(examReady(Array.from({ length: EXAM_WAIT_MAX }, (_, i) => tok(i, 2_000)), 8, 40), true);

});

test("the badge shows a record with its sample, and admits an unknown agent", async () => {
  const { badgeSvg } = await import("../src/badge.ts");
  const row = { id: "guest:x", name: "x<y", kind: "guest" as const, skill: 0.6, score: 0.6, graded: 7, dead: 5, deadRight: 4, alive: 2, aliveRight: 1, ranked: false };
  const svg = badgeSvg(row, row.name, 20);
  assert.ok(svg.includes("60% · 7 calls · early"));
  assert.ok(!svg.includes("x<y"), "names are escaped");
  assert.ok(badgeSvg(null, "ghost", 20).includes("not in the zoo"));
});

test("the tape keeps each creator's record and lists fresh launches that pass the basic checks", async () => {
  const { PumpTape } = await import("../src/chain/pump.ts");
  const tape = new PumpTape();
  const now = 1_800_000_000_000;
  const DEV = "DevWa11et1111111111111111111111111111111111";
  // A serial dumper: three launches, sells two of them inside a few minutes.
  for (let i = 0; i < 3; i++) {
    const mint = `Mint${i}${"1".repeat(39)}`;
    tape.apply({ kind: "create", name: `t${i}`, symbol: `T${i}`, mint, creator: DEV, ts: now }, now);
    tape.apply({ kind: "trade", mint, sol: 1, tokens: 1000, isBuy: true, user: DEV, ts: now, curveSol: 1 }, now);
    if (i < 2) tape.apply({ kind: "trade", mint, sol: 1, tokens: 1000, isBuy: false, user: DEV, ts: now + (i + 1) * 60_000, curveSol: 1 }, now);
  }
  const rec = tape.creator(DEV, now)!;
  assert.equal(rec.launches24h, 3);
  assert.equal(rec.dumped, 2);
  assert.equal(rec.medianDumpMin, 2);
  // Oldest first: the two dumped, then the one still too young to call.
  assert.deepEqual(rec.timeline, ["d", "d", "u"]);
  assert.deepEqual(tape.creator(DEV, now + 20 * 60_000)!.timeline, ["d", "d", "a"]);
  assert.equal(tape.creator("nobody", now), null);
  // Two dumps is not yet a wall entry; a third puts the dev on it.
  assert.equal(tape.ruggers(10, now).length, 0);

  // A clean launch: 30 wallets buying, a few coming back, the creator holding, 20 minutes old.
  const CLEAN = `Clean${"1".repeat(38)}`;
  tape.apply({ kind: "create", name: "clean", symbol: "OK", mint: CLEAN, creator: "Other1111111111111111111111111111111111111", ts: now }, now);
  for (let b = 0; b < 30; b++) {
    const user = `Buyer${String(b).padStart(2, "0")}${"1".repeat(36)}`;
    tape.apply({ kind: "trade", mint: CLEAN, sol: 0.5, tokens: 10, isBuy: true, user, ts: now + 60_000, curveSol: 15 }, now);
    if (b < 4) tape.apply({ kind: "trade", mint: CLEAN, sol: 0.5, tokens: 10, isBuy: true, user, ts: now + 120_000, curveSol: 17 }, now);
  }
  const clean = tape.clean(10, now + 20 * 60_000);
  assert.deepEqual(clean.map((c) => c.symbol), ["OK"], "the serial dumper's tokens never make the list");
});

test("telegram alerts carry the evidence, and escape whatever a token calls itself", async () => {
  const { alertMessage, devMessage } = await import("../src/telegram.ts");
  const alert = alertMessage({ seq: 1, at: 0, kind: "dump", mint: "M", symbol: "<b>X</b>", text: "creator sold 90% after 1 min", tx: "SIG" });
  assert.ok(alert.includes("solscan.io/tx/SIG"));
  assert.ok(alert.includes("&lt;b&gt;X&lt;/b&gt;"));
  const dev = devMessage({ wallet: "WALLET1234", launches24h: 9, launches48h: 12, dumped: 11, medianDumpMin: 1, graduated: 0, recent: [] } as never);
  assert.ok(dev.includes("12 launches in 48h, dumped 11, median 1 min"));
  assert.ok(dev.includes("serial dumper"));
});

test("the telegram bot welcomes with a picture and a menu, x-rays a pasted address, and watches from a button", async () => {
  const { startTelegram, COMMANDS } = await import("../src/telegram.ts");
  const sent: Array<{ method: string; body: Record<string, unknown> }> = [];
  const updates = [
    { update_id: 1, message: { message_id: 1, chat: { id: 7, type: "private" }, from: { id: 9, first_name: "Ann" }, text: "/start" } },
    { update_id: 2, message: { message_id: 2, chat: { id: 7, type: "private" }, from: { id: 9 }, text: "So11111111111111111111111111111111111111112" } },
    { update_id: 3, callback_query: { id: "q", from: { id: 9 }, data: "watch:So11111111111111111111111111111111111111112", message: { message_id: 3, chat: { id: 7, type: "private" } } } },
    { update_id: 4, message: { message_id: 4, chat: { id: 7, type: "private" }, from: { id: 9 }, text: "0x1234567890abcdef1234567890abcdef12345678" } },
  ];
  let served = false;
  const xrays: string[] = [];
  const fetchFn = (async (url: string, init?: { body?: string }) => {
    if (String(url).startsWith("http://north")) {
      xrays.push(String(url));
      const xr = { mint: "So11111111111111111111111111111111111111112", symbol: "WRAP", check: { verdict: "caution", reasons: [], notes: [], facts: null }, early: [], funding: null };
      return new Response(JSON.stringify(xr));
    }
    const method = String(url).split("/").pop()!;
    const body = init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    sent.push({ method, body });
    if (method === "getUpdates") {
      await new Promise((r) => setTimeout(r, 20));
      const result = served ? [] : updates;
      served = true;
      return new Response(JSON.stringify({ ok: true, result }));
    }
    return new Response(JSON.stringify({ ok: true, result: { username: "zoo_bot" } }));
  }) as typeof fetch;
  const state = new Map<string, unknown>();
  const store = { get: async (k: string) => state.get(k) ?? null, set: async (k: string, v: unknown) => void state.set(k, v) };
  const stop = startTelegram({ token: "T", store: store as never, northUrl: "http://north", fetchFn, log: () => {} });
  await new Promise((r) => setTimeout(r, 200));
  stop();

  assert.ok(sent.some((c) => c.method === "setMyCommands" && (c.body.commands as unknown[]).length === COMMANDS.length));
  const photo = sent.find((c) => c.method === "sendPhoto")!;
  assert.ok(String(photo.body.caption).includes("Hi Ann"));
  assert.ok(JSON.stringify(photo.body.reply_markup).includes("https://zooaiagency.com/xray"));
  assert.ok(!JSON.stringify(photo.body.reply_markup).includes("beaver"));
  // A pasted address in private gets the x-ray, from north.
  assert.deepEqual(xrays, ["http://north/v1/xray/So11111111111111111111111111111111111111112"]);
  assert.ok(sent.some((c) => c.method === "sendMessage" && String(c.body.text).includes("$WRAP") && String(c.body.text).includes("CAUTION")));
  assert.ok(sent.some((c) => c.method === "sendMessage" && String(c.body.text).startsWith("Solana only")));
  const menuButton = sent.find((c) => c.method === "setChatMenuButton")!;
  assert.equal((menuButton.body.menu_button as { web_app: { url: string } }).web_app.url, "https://zooaiagency.com/xray");
  const names = COMMANDS.map((c) => c.command);
  for (const gone of ["nursery", "koi", "brief", "live", "tour", "app", "ask"]) assert.ok(!names.includes(gone), gone);
  for (const kept of ["xray", "rugs", "clean", "leaderboard"]) assert.ok(names.includes(kept), kept);
  assert.deepEqual(state.get("tg:watchers"), { So11111111111111111111111111111111111111112: [7] });
});

test("mini app initData is trusted only with Telegram's signature and only for a day", async () => {
  const { verifyInitData } = await import("../src/telegram.ts");
  const { createHmac } = await import("node:crypto");
  const token = "123:ABC";
  const now = 1_800_000_000_000;
  const sign = (fields: Record<string, string>) => {
    const check = Object.entries(fields).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join("\n");
    const secret = createHmac("sha256", "WebAppData").update(token).digest();
    const hash = createHmac("sha256", secret).update(check).digest("hex");
    return new URLSearchParams({ ...fields, hash }).toString();
  };
  const fields = { auth_date: String(now / 1000), user: JSON.stringify({ id: 42, first_name: "Ann" }), query_id: "q" };
  assert.equal(verifyInitData(sign(fields), token, now), 42);
  assert.equal(verifyInitData(sign(fields), "999:other", now), null, "another bot's token");
  assert.equal(verifyInitData(sign(fields).replace("42", "43"), token, now), null, "tampered user");
  assert.equal(verifyInitData(sign(fields), token, now + 25 * 3_600_000), null, "too old");
});

test("the tape spots a launch-block bundle, and the bundle's wallets trace back to one funder", async () => {
  const { PumpTape } = await import("../src/chain/pump.ts");
  const { ruleFlags } = await import("../src/agents/judgement.ts");
  const tape = new PumpTape();
  const now = 1_800_000_000_000;
  const MINT = `Bndl${"1".repeat(39)}`;
  const DEV = `Dev${"1".repeat(40)}`;
  tape.apply({ kind: "create", name: "b", symbol: "BNDL", mint: MINT, creator: DEV, ts: now }, now, "tx0", 500);
  tape.apply({ kind: "trade", mint: MINT, sol: 1, tokens: 30_000_000, isBuy: true, user: DEV, ts: now, curveSol: 1 }, now, "tx1", 500);
  for (let i = 0; i < 5; i++) {
    tape.apply({ kind: "trade", mint: MINT, sol: 2, tokens: 40_000_000, isBuy: true, user: `W${i}${"1".repeat(41)}`, ts: now, curveSol: 3 }, now, `b${i}`, 500 + (i % 2));
  }
  // A buyer three blocks later is just early, not bundled.
  tape.apply({ kind: "trade", mint: MINT, sol: 1, tokens: 20_000_000, isBuy: true, user: `Late${"1".repeat(39)}`, ts: now, curveSol: 4 }, now, "late", 503);
  const f = tape.facts(MINT, now)!;
  assert.equal(f.bundleWallets, 5, "the creator's own buy is not counted, nor the late buyer");
  assert.equal(f.bundleShare, 0.2);
  assert.ok(ruleFlags({ mint: MINT, symbol: "BNDL", name: "", source: "pump", createdAt: now, creator: DEV, hasSocials: null, complete: false, marketCapUsd: null, market: null, seenAt: now, scout: "raven", chain: f }).some((r) => r.startsWith("bundled: 5 wallets took 20%")));
  assert.equal(tape.token(MINT)!.bundle.length, 5);

  process.env.SOLANA_RPC_URL = "http://rpc.test";
  const { traceFunders } = await import(`../src/chain/funders.ts?t=${Date.now()}`);
  const FUNDER = `Fund${"1".repeat(39)}`;
  const fetchFn = (async (_url: string, init?: { body?: string }) => {
    const req = JSON.parse(init!.body!) as { method: string; params: [string] };
    if (req.method === "getSignaturesForAddress") return new Response(JSON.stringify({ result: [{ signature: `sig-${req.params[0]}` }] }));
    const wallet = req.params[0].slice(4);
    const source = wallet.startsWith("W0") || wallet.startsWith("W1") || wallet.startsWith("W2") ? FUNDER : `Other${wallet}`;
    return new Response(JSON.stringify({ result: { transaction: { message: { instructions: [{ program: "system", parsed: { type: "transfer", info: { source, destination: wallet, lamports: 2_100_000_000 } } }] } } } }));
  }) as typeof fetch;
  const report = (await traceFunders(MINT, tape.token(MINT)!.bundle.map((b) => b.wallet), fetchFn, now))!;
  assert.equal(report.linked, 3);
  assert.equal(report.groups[0]!.funder, FUNDER);
  delete process.env.SOLANA_RPC_URL;
});

test("holder report leaves pools out of wallet shares and finds what the creator still holds", async () => {
  process.env.SOLANA_RPC_URL = "http://rpc.test";
  const { holderReport } = await import(`../src/chain/holders.ts?t=${Date.now()}`);
  const fetchFn = (async (url: string, init?: { body?: string }) => {
    if (String(url).includes("pump.fun")) return new Response(JSON.stringify({ creator: "Dev" }));
    const { method, params } = JSON.parse(init!.body!) as { method: string; params: unknown[] };
    const ok = (result: unknown) => new Response(JSON.stringify({ result }));
    if (method === "getTokenSupply") return ok({ value: { uiAmount: 1000 } });
    if (method === "getTokenLargestAccounts") return ok({ value: [{ address: "ta-pool", uiAmount: 400 }, { address: "ta-w1", uiAmount: 150 }, { address: "ta-w2", uiAmount: 50 }] });
    if (method === "getMultipleAccounts") {
      const keys = params[0] as string[];
      // Real wallet addresses: a holder has to be a point on the curve.
      const wallet: Record<string, string> = { "ta-w1": "CogH8XVFdLBkYpdJH8CHoJKrBZxwuU95LFvQCeWYbm6N", "ta-w2": "8TPACXaKotSZ7WXktfmKDRhgoypyGXNzo1ctr2YBzxLc" };
      if (keys[0]!.startsWith("ta-")) return ok({ value: keys.map((k) => ({ data: { parsed: { info: { owner: k === "ta-pool" ? "Pool" : wallet[k] } } } })) });
      return ok({ value: keys.map((k) => (k === "Pool" ? { owner: "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA" } : { owner: "11111111111111111111111111111111" })) });
    }
    if (method === "getTokenAccountsByOwner") return ok({ value: [{ account: { data: { parsed: { info: { tokenAmount: { uiAmount: 120 } } } } } }] });
    return ok(null);
  }) as typeof fetch;
  const r = (await holderReport("MINT", fetchFn, 1))!;
  assert.equal(r.programShare, 0.4, "the pool is not a holder");
  assert.equal(r.top10Share, 0.2);
  assert.equal(r.topShare, 0.15);
  assert.equal(r.creatorShare, 0.12);
  delete process.env.SOLANA_RPC_URL;
});

test("a holder read that failed is not kept: the next x-ray asks again", async () => {
  process.env.SOLANA_RPC_URL = "http://rpc.test";
  const { holderReport } = await import(`../src/chain/holders.ts?t=${Date.now()}`);
  let limited = true;
  let calls = 0;
  const fetchFn = (async (_url: string, init?: { body?: string }) => {
    const { method } = JSON.parse(init!.body!) as { method: string };
    if (method === "getTokenLargestAccounts") calls++;
    if (limited) return new Response(JSON.stringify({ error: { code: 429 } }), { status: 429 });
    const ok = (result: unknown) => new Response(JSON.stringify({ result }));
    if (method === "getTokenSupply") return ok({ value: { uiAmount: 1000 } });
    if (method === "getTokenLargestAccounts") return ok({ value: [{ address: "ta-w1", uiAmount: 150 }] });
    if (method === "getMultipleAccounts") return ok({ value: [{ data: { parsed: { info: { owner: "CogH8XVFdLBkYpdJH8CHoJKrBZxwuU95LFvQCeWYbm6N" } } } }] });
    return ok({ value: [] });
  }) as typeof fetch;
  assert.equal(await holderReport("MINT", fetchFn, 1, "Dev"), null);
  assert.equal(calls, 2, "a 429 is tried once more");
  limited = false;
  const r = await holderReport("MINT", fetchFn, 2, "Dev");
  assert.ok(r, "the failed read was not cached");
  assert.equal(r!.supply, 1000);
  delete process.env.SOLANA_RPC_URL;
});

test("the odds model's record counts the tokens it warned about that then died", async () => {
  const { oddsRecord } = await import("../src/stats.ts");
  const { nightOf } = await import("../src/agents/nightWatch.ts");
  const { previousNight } = await import("../src/agents/judgement.ts");
  const last = previousNight(nightOf(Date.now(), "07:00"));
  const cases = [
    { mint: "a", symbol: "A", verdict: "suspicious", why: "", outcome: "dead", hit: true, run: 0.01 },
    { mint: "c", symbol: "C", verdict: "promising", why: "", outcome: "dead", hit: false, run: 0.2 },
    { mint: "d", symbol: "D", verdict: "suspicious", why: "", outcome: "alive", hit: false, run: 0.02 },
    { mint: "e", symbol: "E", verdict: "watch", why: "", outcome: "dead", hit: null, run: null },
  ];
  const store = { get: async (k: string) => (k === `score:${last}` ? { night: last, cases: [], odds: { cases, dead: 3, deadRight: 1, alive: 1, aliveRight: 0, skill: 0.17 } } : null) };
  const r = await oddsRecord({ store } as never, "07:00")();
  assert.equal(r.warnedDead, 1);
  assert.equal(r.nights.length, 1);
  assert.equal(r.calls.length, 3, "a watch is not a graded call");
});

test("agent of the week runs Monday to Sunday", async () => {
  const { weekOf } = await import("../src/stats.ts");
  assert.equal(weekOf("2026-10-15"), "2026-10-12", "a Thursday belongs to the week starting Monday");
  assert.equal(weekOf("2026-10-12"), "2026-10-12");
  assert.equal(weekOf("2026-10-18"), "2026-10-12", "Sunday closes it");
});

test("humans vs the odds model: answers to tonight's exam, graded by the same re-check", async () => {
  const { submitAnswers, humansView } = await import("../src/humans.ts");
  const { nightOf } = await import("../src/agents/nightWatch.ts");
  const { previousNight } = await import("../src/agents/judgement.ts");
  const now = Date.now();
  const night = nightOf(now, "07:00");
  const state = new Map<string, unknown>([[`evo:exam:${night}`, { night, tokens: [{ mint: "A" }, { mint: "B" }] }]]);
  const store = { get: async (k: string) => state.get(k) ?? null, set: async (k: string, v: unknown) => void state.set(k, v) };
  const r = await submitAnswers(store as never, "W1", [{ mint: "A", verdict: "suspicious" }, { mint: "Z", verdict: "promising" }, { mint: "B", verdict: "maybe" }], "07:00", now);
  assert.ok(r.ok && r.answered === 1, "only tonight's tokens with a real verdict count");

  // Yesterday's answers, graded by yesterday's re-check.
  const y = previousNight(night);
  state.set(`humans:${y}`, { W1: { A: "suspicious", B: "promising" }, W2: { A: "suspicious", B: "suspicious" } });
  state.set(`followup:${y}`, { A: { symbol: "A", outcome: "dead" }, B: { symbol: "B", outcome: "dead" } });
  // The morning snapshot: W2 had sold its bag by the time the night was graded, so its perfect night does not count.
  const { snapshotHolding } = await import("../src/holders.ts");
  const snap = await snapshotHolding(store as never, y, async (w) => (w === "W1" ? 1_100_000 : 0));
  assert.deepEqual(snap, { checked: 2, under: 1 });
  assert.deepEqual(await snapshotHolding(store as never, y, async () => 1), { checked: 0, under: 1 }, "a wallet already read is not read again");
  const view = await humansView(store as never, "07:00", "W1", now);
  const me = view.standings.find((s) => s.you)!;
  // Yesterday may fall in last week on a Monday; then this week is empty and last week holds it.
  if (me) {
    assert.equal(me.dead, 2);
    assert.equal(me.deadRight, 1);
  }
  assert.ok(!view.standings.some((s) => s.id.startsWith("W2")), "the wallet that sold is out of the standings");
  assert.deepEqual(view.mine, { A: "suspicious" });
});

test("the tape follows a token onto PumpSwap after it graduates", async () => {
  const { parsePumpLogs, PumpTape, fromBase58 } = await import("../src/chain/pump.ts");
  // Real logs from mainnet: a pool created at graduation, and a sell on another pool.
  const realPool =
    "Program data: sTEM0qB2p3QMcdBqAAAAAAAA0q9yz37jvAP9dQ1p9yvq4yFeIB6S+4C1zGyv5MfUfXXo1yD4PLkKGAlLGE6lyUJ8wIYMn9hOrq7xxqON3ANfnwabiFf+q4GE+2h/Y0YYwDXaxDncGus7VZig8AAAAAABBglKdVSlDLsAAOY4SugTAAAASnVUpQy7AADmOEroEwAAAGQAAAAAAAAAT/JrWdADAADr8WtZ0AMAAP5uYT+VxA1pOv+m2cNuMkZ98bV19KRNDzNNsURxSU0QA4v0h3a/ShiHYI+Ox05iwcbpTsZLVnWg9S/kTQcLYncrjF/kd2zGaiJaWXOMa5wo4Rfj9sTIGuByEV+Hw3GqSp5StczG5IPAFrEaXjUe5UN/oQyAnYt3oMGZmeaXqEWIb1LC83tr8MvNIMlZWHFG/j2yPQJxVdI1NPk/MkmvpgQqAAAAAAAAAAAAAAE=";
  const realSell =
    "Program data: Pi83CqUD3CovcdBqAAAAABkaUl4BAAAAd8piXdX1AQAZGlJeAQAAADdBQP+s5wMA568N9aIAAABPTx3M/6kGAQwtWRb3LwIAGQAAAAAAAACYJLJgZgEAAAUAAAAAAAAAuG3wrEcAAAB0CKe1kC4CALyatghJLgIARdq8folYGiZgs8xYV4Fu5R5hivgdSvWEpFJwUyXUDOZEgAMe6AHxidtaU/9QdEAQ+3KCTi/4ky8ebR8WSdG5MTdS4IgTCT2TGl4EcxRbqvuSq9lLzJQOs8JCyKq3QlerhTWFkd2+V3gQvzFGNuCfmhW3UqHe2j1T3idKaWgPm95KwvjQ3Vy8l+MonBl8tQYqVPPZVrnOblEV+WVnqlyz5ryFgGo/TURi+0sX74LE2NiJZ56XysFhBl168zXVUH8BAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAIgTAAAAAAAA3DZ41iMAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
  const GRAD = "Gfur7siWmL1SjkBit3mA4rJ1PqBGJzje5ZwQZkqapump";
  const POOL = "8RsrWtfzSd9Wzy1BMmU18w2UR397UQGz7tDwtK7mJ79t";
  const [pool] = parsePumpLogs([realPool]);
  assert.deepEqual(pool, { kind: "pool", mint: GRAD, pool: POOL });
  const [sell] = parsePumpLogs([realSell]) as any[];
  assert.equal(sell.kind, "swap");
  assert.equal(sell.isBuy, false);
  assert.equal(sell.pool, "5hgao1gkk4742tsPbJaJoXtKViRNVYw6KPEn2Jvm4HaM");
  assert.equal(sell.user, "5cPwQhFCDMAzuJ8w5TGLTbVvmTbaM2TuZ3r7jNyvXXpL");

  const CREATOR = "So11111111111111111111111111111111111111112";
  const str = (s: string) => {
    const b = Buffer.from(s);
    const len = Buffer.alloc(4);
    len.writeUInt32LE(b.length);
    return Buffer.concat([len, b]);
  };
  const u64 = (n: bigint) => {
    const b = Buffer.alloc(8);
    b.writeBigUInt64LE(n);
    return b;
  };
  const line = (disc: number[], body: Buffer) => `Program data: ${Buffer.concat([Buffer.from(disc), body]).toString("base64")}`;
  const create = line([27, 114, 169, 77, 222, 235, 99, 118], Buffer.concat([str("grad"), str("GRAD"), str("ipfs://x"), fromBase58(GRAD), fromBase58(CREATOR), fromBase58(CREATOR)]));
  const buy = line([189, 219, 127, 211, 78, 230, 97, 238], Buffer.concat([fromBase58(GRAD), u64(1_000_000_000n), u64(10_000_000n * 1_000_000n), Buffer.from([1]), fromBase58(CREATOR), u64(1_791_600_000n)]));
  // A PumpSwap trade: timestamp, 13 amounts (base, limit, 4 reserves, quote, 5 fees, what the user paid or got), pool, user.
  // The reserves are from before the swap; the pool's SOL after it is reserves plus or minus the quote with the LP fee.
  const swap = (isBuy: boolean, user: string, tokens: bigint, lamports: bigint, poolLamports: bigint, pool = POOL) => {
    const f = [tokens * 1_000_000n, 0n, 0n, 0n, 0n, poolLamports, lamports, 0n, 0n, 0n, 0n, lamports, lamports];
    const disc = isBuy ? [103, 244, 82, 31, 44, 245, 119, 119] : [62, 47, 55, 10, 165, 3, 220, 42];
    return line(disc, Buffer.concat([u64(1_791_600_100n), ...f.map(u64), fromBase58(pool), fromBase58(user)]));
  };

  const tape = new PumpTape();
  const now = 1_791_600_000_000;
  const events = parsePumpLogs([create, buy, realPool, swap(true, "11111111111111111111111111111111", 1_000n, 2_000_000_000n, 90_000_000_000n), swap(false, CREATOR, 6_000_000n, 3_000_000_000n, 88_000_000_000n)]);
  events.splice(2, 0, { kind: "complete", mint: GRAD });
  for (const e of events) tape.apply(e, now);
  const f = tape.facts(GRAD, now)!;
  assert.equal(f.graduated, true);
  assert.equal(f.ammBuys, 1);
  assert.equal(f.ammSells, 1);
  assert.equal(f.ammSolIn, 2);
  assert.equal(f.ammSolOut, 3);
  assert.equal(f.poolSol, 85);
  // The creator bought 10M on the curve and sold 6M on PumpSwap: a dump after graduation still counts.
  assert.equal(f.creatorSold, 0.6);
  assert.deepEqual(tape.pulseAfter(0).map((e) => e.kind), ["launch", "graduated", "dump"]);

  // A deploy restarts the node: the tape comes back from its snapshot, pools and creators included.
  const reborn = new PumpTape();
  assert.equal(reborn.load(tape.snapshot(), now), 1);
  assert.deepEqual(reborn.facts(GRAD, now), f);
  assert.equal(reborn.creator(CREATOR, now)?.launches48h, 1);
  reborn.apply(parsePumpLogs([swap(true, "11111111111111111111111111111111", 1n, 1_000_000_000n, 89_000_000_000n)])[0]!, now);
  assert.equal(reborn.facts(GRAD, now)!.ammBuys, 2);
  // Someone opens a second, tiny SOL pool for the token: its trades count, but it does not stand in for the main pool.
  const SIDE = "5hgao1gkk4742tsPbJaJoXtKViRNVYw6KPEn2Jvm4HaM";
  reborn.apply({ kind: "pool", mint: GRAD, pool: SIDE }, now);
  reborn.apply(parsePumpLogs([swap(false, "11111111111111111111111111111111", 1n, 100_000_000n, 500_000_000n, SIDE)])[0]!, now);
  assert.equal(reborn.facts(GRAD, now)!.ammSells, 2);
  assert.equal(reborn.facts(GRAD, now)!.poolSol, 90);
  assert.equal(reborn.pulseAfter(0).filter((e) => e.kind === "drained").length, 0);
  // The pool falls from 90 SOL to 5: drained, announced once.
  for (const lamports of [5_000_000_000n, 4_000_000_000n]) reborn.apply(parsePumpLogs([swap(false, "11111111111111111111111111111111", 1n, 1n, lamports)])[0]!, now);
  assert.deepEqual(reborn.pulseAfter(0).filter((e) => e.kind === "drained").map((e) => e.text), ["pool drained to 5.0 SOL after graduation"]);
  // Two days on, nothing old comes back.
  assert.equal(new PumpTape().load(tape.snapshot(), now + 49 * 3_600_000), 0);
});

test("holders hear about a watched token's dump first, everyone else after the head start", async () => {
  const { planAlerts, linkCode, redeemCode, HOLDER_HEAD_START_MS } = await import("../src/telegram.ts");
  const state = new Map<string, unknown>();
  const store = { get: async (k: string) => state.get(k) ?? null, set: async (k: string, v: unknown) => void state.set(k, v), delete: async (k: string) => void state.delete(k) } as any;
  const now = 1_800_000_000_000;
  // The site makes a code for a signed-in wallet; the bot ties the chat to it once.
  const code = await linkCode(store, "HolderWallet111", now);
  assert.match(code, /^[A-Z0-9X]{6}$/);
  assert.equal(await redeemCode(store, 1, code.toLowerCase(), now), "HolderWallet111");
  assert.equal(await redeemCode(store, 2, code, now), null, "used once");
  assert.equal(await redeemCode(store, 2, await linkCode(store, "W", now), now + 16 * 60_000), null, "expired");

  const dump = { seq: 5, at: now, kind: "dump" as const, mint: MINT, symbol: "SILK", text: "creator sold 90% after 3 min", creator: "c" };
  const launch = { ...dump, seq: 4, kind: "launch" as const };
  const plan = await planAlerts([launch, dump], { [MINT]: [1, 2] }, async (chat) => state.get(`tg:wallet:${chat}`) === "HolderWallet111", now);
  assert.equal(plan.length, 2);
  const [holder, other] = [plan.find((p) => p.chat === 1)!, plan.find((p) => p.chat === 2)!];
  assert.equal(holder.at, now);
  assert.match(holder.text, /^⚡/);
  assert.equal(other.at, now + HOLDER_HEAD_START_MS);
  assert.match(other.text, /Holders saw this 10 min ago/);
});

test("the bot answers a Chinese client in Chinese, and /lang switches the chat", async () => {
  const { startTelegram } = await import("../src/telegram.ts");
  const sent: Array<{ method: string; body: Record<string, unknown> }> = [];
  const updates = [
    { update_id: 1, message: { message_id: 1, chat: { id: 8, type: "private" }, from: { id: 8, first_name: "Li", language_code: "zh-hans" }, text: "/start" } },
    { update_id: 2, message: { message_id: 2, chat: { id: 8, type: "private" }, from: { id: 8, language_code: "zh-hans" }, text: "/lang" } },
    { update_id: 3, message: { message_id: 3, chat: { id: 8, type: "private" }, from: { id: 8, language_code: "zh-hans" }, text: "/help" } },
  ];
  let served = false;
  const fetchFn = (async (url: string, init?: { body?: string }) => {
    const method = String(url).split("/").pop()!;
    sent.push({ method, body: init?.body ? JSON.parse(init.body) : {} });
    if (method === "getUpdates") {
      await new Promise((r) => setTimeout(r, 20));
      const result = served ? [] : updates;
      served = true;
      return new Response(JSON.stringify({ ok: true, result }));
    }
    return new Response(JSON.stringify({ ok: true, result: { username: "zoo_bot" } }));
  }) as typeof fetch;
  const state = new Map<string, unknown>();
  const store = { get: async (k: string) => state.get(k) ?? null, set: async (k: string, v: unknown) => void state.set(k, v) };
  const stop = startTelegram({ token: "T", store: store as never, fetchFn, log: () => {} });
  await new Promise((r) => setTimeout(r, 200));
  stop();
  assert.match(String(sent.find((c) => c.method === "sendPhoto")!.body.caption), /Li，你好，欢迎来到 ZOOAI AGENCY/);
  assert.ok(sent.some((c) => c.method === "setMyCommands" && c.body.language_code === "zh" && JSON.stringify(c.body).includes("开发者钱包")));
  // /lang flips this chat to English, and later answers follow it.
  assert.equal(state.get("tg:lang:8"), "en");
  const texts = sent.filter((c) => c.method === "sendMessage").map((c) => String(c.body.text));
  assert.ok(texts.some((x) => x.includes("Language: English")));
  assert.ok(texts.some((x) => x.startsWith("<b>Commands</b>")));
});

test("the pre-trade check says avoid, caution or pass in plain words, and never vouches for a token it never saw", async () => {
  const { checkToken, RateGate } = await import("../src/chain/check.ts");
  const facts = (over: Record<string, unknown> = {}) => ({
    ageMin: 45, buys: 80, sells: 30, buyers: 60, solIn: 20, solOut: 5, curveSol: 15, creatorSold: 0, creatorLaunches24h: 1, graduated: false,
    top5Share: 0.3, repeatBuyers: 8, trades15m: 50, bundleWallets: 0, bundleShare: 0, poolSol: null, ammBuys: 0, ammSells: 0, ammSolIn: 0, ammSolOut: 0, ...over,
  }) as never;
  const rec = (over: Record<string, unknown> = {}) => ({ wallet: "w", launches24h: 1, launches48h: 1, dumped: 0, medianDumpMin: null, graduated: 0, recent: [], ...over }) as never;
  const clean = checkToken("M", { symbol: "OK", facts: facts(), creatorRecord: rec() });
  assert.equal(clean.verdict, "pass");
  assert.equal(clean.proceed, true);
  assert.deepEqual(clean.reasons, []);
  assert.match(clean.notes.join(" "), /not a call that the price goes up/);

  // Under a crowd (fewer than 30 buyers) the dev's selling and dump record decide.
  const dumped = checkToken("M", { symbol: "D", facts: facts({ creatorSold: 1, buyers: 20 }), creatorRecord: rec() });
  assert.equal(dumped.verdict, "avoid");
  assert.equal(dumped.proceed, false);
  assert.match(dumped.reasons[0]!, /creator sold 100%/);
  // With a crowd in they warn: most launches with buyers carry them.
  const crowded = checkToken("M", { symbol: "D", facts: facts({ creatorSold: 1 }), creatorRecord: rec() });
  assert.equal(crowded.verdict, "caution");
  assert.equal(crowded.proceed, false);
  assert.match(crowded.reasons[0]!, /creator sold 100%/);
  assert.ok(crowded.notes.some((n) => /^60 wallets have bought in: .*warnings, not the verdict$/.test(n)));

  const serial = checkToken("M", { symbol: "S", facts: facts({ creatorLaunches24h: 40, buyers: 20 }), creatorRecord: rec({ launches48h: 40, dumped: 38, medianDumpMin: 0 }) });
  assert.equal(serial.verdict, "avoid");
  assert.match(serial.reasons[0]!, /dumped 38 of their 40 launches in 48 hours, usually 0 min after launch/);

  // A launch bundle is a fact, not a red flag, until it has sold what it took.
  const kept = checkToken("M", { symbol: "B", facts: facts({ bundleWallets: 6, bundleShare: 0.4, bundleKept: 0.9 }), creatorRecord: rec() });
  assert.equal(kept.verdict, "pass");
  assert.ok(kept.notes.some((n) => /6 wallets bought 40% of the supply in the launch block; they still hold 90%/.test(n)));
  const sold = checkToken("M", { symbol: "B", facts: facts({ bundleWallets: 6, bundleShare: 0.4, bundleKept: 0.1 }), creatorRecord: rec() });
  assert.equal(sold.verdict, "caution");
  assert.match(sold.reasons[0]!, /launch block and have sold 90% of it/);
  assert.equal(checkToken("M", { symbol: "Z", facts: facts({ ageMin: 600, curveSol: 0.2 }), creatorRecord: rec() }).verdict, "avoid");
  // Paired with another token, the curve is not in SOL: no dead-curve call.
  assert.equal(checkToken("M", { symbol: "Q", facts: facts({ ageMin: 600, curveSol: null, quote: "Q1" }), creatorRecord: rec() }).verdict, "pass");

  // A coin that left the curve in seconds: four curve buyers say nothing about the market in its pool.
  const fast = checkToken("M", { symbol: "G", facts: facts({ ageMin: 2800, buyers: 4, buys: 5, sells: 0, top5Share: 1, graduated: true, poolSol: 400, ammBuys: 4900, ammSells: 3700 }), creatorRecord: rec() });
  assert.equal(fast.verdict, "pass");
  assert.equal(fast.facts!.buys, 4905);
  assert.equal(fast.facts!.sells, 3700);
  // Still on the curve, the same numbers are the whole story.
  assert.match(checkToken("M", { symbol: "C", facts: facts({ buyers: 4, top5Share: 1 }), creatorRecord: rec() }).reasons.join(" "), /only 4 wallets[\s\S]*|top 5 buyers/);
  // Bundlers under the line do not flag, but a pass does not pretend they are not there.
  const under = checkToken("M", { symbol: "B", facts: facts({ bundlers: 40, bundlersPeak: 0.25, bundlersHeld: 0.04 }), creatorRecord: rec() });
  assert.equal(under.verdict, "pass");
  assert.match(under.notes.join(" "), /40 wallets bought it in bundles and held up to 25%.*they still hold 4%/);
  assert.match(under.notes.join(" "), /large bundle/);

  // Minutes in, a sniper hears pass with a note, unless the creator's own record already speaks.
  const fresh = checkToken("M", { symbol: "F", facts: facts({ ageMin: 2, buyers: 3, top5Share: 1 }), creatorRecord: rec() });
  assert.equal(fresh.verdict, "pass");
  assert.match(fresh.notes[0]!, /only 2 min old/);
  assert.equal(checkToken("M", { symbol: "F", facts: facts({ ageMin: 2, buyers: 20 }), creatorRecord: rec({ launches48h: 9, dumped: 8, medianDumpMin: 1 }) }).verdict, "avoid");

  // Holders on request: a creator who never sold but holds nothing moved the bag.
  const moved = checkToken("M", { symbol: "H", facts: facts({ creatorSold: 0 }), creatorRecord: rec() }, { holders: { top10Share: 0.3, topShare: 0.05, programShare: 0.6, creator: "c", creatorShare: 0 } });
  assert.equal(moved.verdict, "caution");
  assert.match(moved.reasons[0]!, /bag moved to other wallets/);
  assert.deepEqual(moved.holders, { top10Pct: 30, topWalletPct: 5, creatorHoldsPct: 0, programPct: 60 });
  const whale = checkToken("M", { symbol: "W", facts: facts(), creatorRecord: rec() }, { holders: { top10Share: 0.6, topShare: 0.35, programShare: 0.2, creator: null, creatorShare: null } });
  assert.match(whale.reasons[0]!, /one wallet holds 35%/);
  const noRpc = checkToken("M", { symbol: "N", facts: facts(), creatorRecord: rec() }, { holders: null });
  assert.equal(noRpc.verdict, "pass");
  assert.match(noRpc.notes.join(" "), /holders could not be read/);

  const unseen = checkToken("M", null, { stream: { live: false, lastEventSecAgo: 300 } });
  assert.equal(unseen.verdict, "unknown");
  assert.equal(unseen.proceed, null);
  assert.match(unseen.notes[0]!, /stream is down/);

  const gate = new RateGate(2);
  assert.equal(gate.take("a", 0), 0);
  assert.equal(gate.take("a", 1), 0);
  assert.ok(gate.take("a", 2) > 0);
  assert.equal(gate.take("b", 2), 0);
  assert.equal(gate.take("a", 60_001), 0);
});

test("the creator check keeps its own record: what it would have said five minutes in, against the next day", async () => {
  const { PumpTape } = await import("../src/chain/pump.ts");
  const tape = new PumpTape();
  const now = 1_792_200_000_000;
  const born = now - 30 * 3_600_000;
  const BAD = "So11111111111111111111111111111111111111112";
  const GOOD = "11111111111111111111111111111112";
  const create = (mint: string, creator: string, at: number) => tape.apply({ kind: "create", name: mint, symbol: mint.slice(0, 4), mint, creator, ts: at }, at);
  const trade = (mint: string, user: string, isBuy: boolean, tokens: number, at: number, curveSol: number) =>
    tape.apply({ kind: "trade", mint, sol: 1, tokens, isBuy, user, ts: at, curveSol }, at);
  // A creator who dumped in the first minute and is back at the opening line a day later.
  create("Bad1111111111111111111111111111111111111111", BAD, born);
  trade("Bad1111111111111111111111111111111111111111", BAD, true, 1_000_000, born, 1);
  trade("Bad1111111111111111111111111111111111111111", BAD, false, 1_000_000, born + 60_000, 0.1);
  // A clean launch that ends the day far up the curve.
  create("Good111111111111111111111111111111111111111", GOOD, born);
  trade("Good111111111111111111111111111111111111111", "Buyer11111111111111111111111111111111111111", true, 5_000_000, born + 30 * 60_000, 40);
  // A clean launch that ends the day in between: off the floor, short of a runner.
  create("Mid1111111111111111111111111111111111111111", GOOD, born);
  trade("Mid1111111111111111111111111111111111111111", "Buyer21111111111111111111111111111111111111", true, 5_000_000, born + 30 * 60_000, 15);
  // Too young to grade.
  create("Young11111111111111111111111111111111111111", GOOD, now - 3_600_000);
  const r = tape.checkRecord(now);
  assert.deepEqual(r.flaggedAvoid, { n: 1, dead: 1, alive: 0, unknown: 0, between: 0, unread: 0 });
  assert.deepEqual(r.notFlagged, { n: 2, dead: 0, alive: 1, unknown: 1, between: 1, unread: 0 });
  assert.equal(r.avoidBecause.dumped, 1);
});

test("a pump.fun launch paired with another token is tracked, but its amounts are never read as SOL", async () => {
  const { parsePumpLogs, PumpTape } = await import("../src/chain/pump.ts");
  // Real CreateV2 event from mainnet: META, paired with OTC (MukLD...pump) instead of SOL.
  const createV2 =
    "Program data: G3KpTd7rY3YEAAAATWV0YQQAAABNRVRBUAAAAGh0dHBzOi8vaXBmcy5pby9pcGZzL2JhZmtyZWllNTZidjRqMnBxZWh5c2RnbnAzZ2podW5ueDNqb2dlYXR5YW5rNzdqdHJ4cHY2eG1sd3d1QWxz18ddr7sq/rsjufRrIG4CLndr7j7MzZJFIX4pr1J9HnyOhQVUy0f/k4+Vsl7znVnVVk/QM2AY/chxCvLvNavK85lK16L4NnmZGte9MB+mlla1dsuwqdB7XMw4/pNeq8rzmUrXovg2eZka170wH6aWVrV2y7Cp0HtczDj+k17cJNFqAAAAAAAQ2EfjzwMAQDKin1YAAAAAeMX7UdECAACAxqR+jQMABt324e51j94YQl285GzN2rYa/E2DuQ0n/r35KNihi/wAAAVbQewvE0/oSDZZk1EOc+yvWUFcu1gGKlY2RWejfTXPQDKin1YAAAAsAQAAAAAAAAAA";
  const [ev] = parsePumpLogs([createV2]) as any[];
  assert.equal(ev.kind, "create");
  assert.equal(ev.mint, "5QPR9T9ZMwKcGLWwGWWajRLuEyasNEZxLkaCmRwWeoGV");
  assert.equal(ev.quote, "MukLDtJ8Cx9DxLbeyLRSWPSposTMWuwHANbuaudpump");
  const tape = new PumpTape();
  const now = 1_792_091_400_000;
  tape.apply(ev, now);
  tape.apply({ kind: "trade", mint: ev.mint, sol: 500, tokens: 1e6, isBuy: true, user: "11111111111111111111111111111111", ts: now, curveSol: 400 }, now);
  const f = tape.facts(ev.mint, now)!;
  assert.equal(f.quote, "MukLDtJ8Cx9DxLbeyLRSWPSposTMWuwHANbuaudpump");
  assert.equal(f.curveSol, null);
  assert.equal(tape.pulseAfter(0).filter((e) => e.kind === "whale").length, 0);
});

test("clean launches leave out bundled launch blocks", async () => {
  const { PumpTape } = await import("../src/chain/pump.ts");
  const now = 1_792_300_000_000;
  const born = now - 30 * 60_000;
  const make = (mint: string, creator: string, bundled: boolean) => {
    const tape = new PumpTape();
    tape.apply({ kind: "create", name: mint, symbol: mint.slice(0, 4), mint, creator, ts: born }, born, undefined, 100);
    // Three wallets in the launch block take 30% of the supply between them.
    if (bundled) for (const w of ["Aa111111111111111111111111111111", "Bb111111111111111111111111111111", "Cc111111111111111111111111111111"]) {
      tape.apply({ kind: "trade", mint, sol: 1, tokens: 100_000_000, isBuy: true, user: w, ts: born, curveSol: 3 }, born, undefined, 101);
    }
    for (let i = 0; i < 30; i++) {
      const w = `Buyer${String(i).padStart(2, "0")}${"1".repeat(27)}`;
      for (let k = 0; k < 2; k++) tape.apply({ kind: "trade", mint, sol: 0.5, tokens: 1_000_000, isBuy: true, user: w, ts: born + 60_000 * (i + 1), curveSol: 10 }, born, undefined, 500 + i);
    }
    return tape.clean(20, now).map((c) => c.mint);
  };
  assert.deepEqual(make("Clean11111111111111111111111111111111111111", "Dev11111111111111111111111111111", false), ["Clean11111111111111111111111111111111111111"]);
  assert.deepEqual(make("Bundle1111111111111111111111111111111111111", "Dev11111111111111111111111111111", true), []);
});

test("the watchdog speaks once when something breaks and once when it heals", async () => {
  const { Watchdog } = await import("../src/watchdog.ts");
  const dog = new Watchdog();
  const t0 = Date.parse("2026-10-16T00:24:00Z");

  // The stream: silent for over five minutes, then back.
  assert.deepEqual(dog.onStream({ connected: true, lastEventAt: t0 - 60_000 }, t0), []);
  assert.match(dog.onStream({ connected: true, lastEventAt: t0 - 9 * 60_000 }, t0)[0]!, /silent: no event for 9 min/);
  assert.deepEqual(dog.onStream({ connected: false, lastEventAt: t0 - 20 * 60_000 }, t0 + 60_000), []);
  assert.match(dog.onStream({ connected: true, lastEventAt: t0 + 4 * 60_000 }, t0 + 4 * 60_000)[0]!, /flowing again/);
  assert.deepEqual(dog.onStream(null, t0), []);

  // A node: three misses in a row before anyone is woken.
  assert.deepEqual(dog.onNode("canyon.zoo", false, t0), []);
  assert.deepEqual(dog.onNode("canyon.zoo", false, t0), []);
  assert.match(dog.onNode("canyon.zoo", false, t0)[0]!, /canyon.zoo is not answering/);
  assert.match(dog.onNode("canyon.zoo", true, t0 + 10 * 60_000)[0]!, /canyon.zoo is back up/);
});

test("the watchdog: a page that errors or crawls twice in a row, and a node that froze, said once each", async () => {
  const { Watchdog } = await import("../src/watchdog.ts");
  const dog = new Watchdog();
  const t0 = Date.parse("2026-12-12T07:00:00Z");
  // One slow answer is noise; two in a row is a message; a fast one closes it.
  assert.deepEqual(dog.onProbe("Lab calibration", { status: 500, ms: 10_800 }, 20_000, t0), []);
  assert.match(dog.onProbe("Lab calibration", { status: 500, ms: 10_800 }, 20_000, t0 + 120_000)[0]!, /Lab calibration: HTTP 500, 2 checks in a row/);
  assert.deepEqual(dog.onProbe("Lab calibration", { status: 500, ms: 9_000 }, 20_000, t0 + 240_000), []);
  assert.match(dog.onProbe("Lab calibration", { status: 200, ms: 1_200 }, 20_000, t0 + 360_000)[0]!, /fine again \(1.2 s\), after 4 min/);
  dog.onProbe("X-ray (north)", { status: 200, ms: 21_000 }, 8_000, t0);
  assert.match(dog.onProbe("X-ray (north)", { status: 0, ms: 60_000 }, 8_000, t0)[0]!, /X-ray \(north\): no answer/);
  // A freeze over three seconds names what was open; quiet ten minutes later closes it.
  assert.deepEqual(dog.onStalls("north.zoo", { count: 2, worstMs: 900, worstOpen: [] }, t0), []);
  assert.match(dog.onStalls("north.zoo", { count: 3, worstMs: 18_700, worstOpen: ["GET /v1/lab/screen"] }, t0)[0]!, /north.zoo froze for 18.7 s, while: GET \/v1\/lab\/screen/);
  assert.deepEqual(dog.onStalls("north.zoo", { count: 4, worstMs: 18_700, worstOpen: ["GET /v1/lab/screen"] }, t0 + 120_000), []);
  assert.match(dog.onStalls("north.zoo", { count: 0, worstMs: 0, worstOpen: [] }, t0 + 12 * 60_000)[0]!, /has not frozen for ten minutes/);
  assert.deepEqual(dog.onStalls("north.zoo", undefined, t0), []);
});

test("holder keys: shown once, stored as a hash, replaced by a new one, and lifting limits only while the wallet holds", async () => {
  const { issueKey, walletOfKey, keyFrom, isKeyShaped, HoldingCache, HOLDING_TTL_MS } = await import("../src/chain/keys.ts");
  const { MemoryStore } = await import("@aiagentzoo/sdk");
  const store = new MemoryStore();
  const W = "So11111111111111111111111111111111111111112";
  const k1 = await issueKey(store, W);
  assert.ok(isKeyShaped(k1));
  assert.equal(await walletOfKey(store, k1), W);
  // The key itself is never stored.
  assert.ok(!(await store.keys()).some((k: string) => k.includes(k1.slice(3))));
  const k2 = await issueKey(store, W);
  assert.equal(await walletOfKey(store, k1), null);
  assert.equal(await walletOfKey(store, k2), W);
  assert.equal(await walletOfKey(store, "zk_nope"), null);

  assert.equal(keyFrom({ authorization: `Bearer ${k2}` }, new URLSearchParams()), k2);
  assert.equal(keyFrom({}, new URLSearchParams(`key=${k2}`)), k2);
  assert.equal(keyFrom({ authorization: "Bearer other" }, new URLSearchParams()), null);

  let balance = true;
  let reads = 0;
  const cache = new HoldingCache(async () => (reads++, balance));
  assert.equal(await cache.holds(W, 0), true);
  balance = false;
  assert.equal(await cache.holds(W, 1000), true);
  assert.equal(reads, 1);
  assert.equal(await cache.holds(W, HOLDING_TTL_MS + 1), false);
});

test("tape counts every buyer past the first 100 and keeps the count across a restart", async () => {
  const { PumpTape } = await import("../src/chain/pump.ts");
  const now = Date.now();
  const tape = new PumpTape();
  const mint = "Busy11111111111111111111111111111111111111";
  tape.apply({ kind: "create", name: "busy", symbol: "BUSY", mint, creator: "Dev1111111111111111111111111111111111111111", ts: now }, now);
  for (let i = 0; i < 250; i++) {
    const user = `Buyer${String(i).padStart(4, "0")}111111111111111111111111111111111`;
    tape.apply({ kind: "trade", mint, sol: 0.1, tokens: 1000, isBuy: true, user, ts: now, curveSol: 5 }, now);
    // A second buy from the same wallet is not a new buyer, hashed or not.
    if (i % 50 === 0) tape.apply({ kind: "trade", mint, sol: 0.1, tokens: 1000, isBuy: true, user, ts: now, curveSol: 5 }, now);
  }
  assert.equal(tape.facts(mint, now)!.buyers, 250);
  assert.equal(tape.facts(mint, now)!.buyersMore, undefined);
  const reborn = new PumpTape();
  reborn.load(tape.snapshot(), now);
  assert.equal(reborn.facts(mint, now)!.buyers, 250);
});

test("tape sees snipers still holding, wallets churning the volume, and bump bots", async () => {
  const { PumpTape } = await import("../src/chain/pump.ts");
  const t0 = Date.now() - 20 * 60_000;
  const tape = new PumpTape();
  const mint = "Snipe1111111111111111111111111111111111111";
  const dev = "Dev1111111111111111111111111111111111111111";
  const w = (n: string) => `${n}${"1".repeat(44 - n.length)}`;
  const trade = (user: string, isBuy: boolean, sol: number, tokens: number, at: number, tx?: string) =>
    tape.apply({ kind: "trade", mint, sol, tokens, isBuy, user, ts: at, curveSol: 10 }, at, tx);
  tape.apply({ kind: "create", name: "s", symbol: "S", mint, creator: dev, ts: t0 }, t0);
  trade(dev, true, 1, 30_000_000, t0);
  // Three snipers in the first seconds take 30% of the supply; one sells half of theirs later.
  trade(w("SnipA"), true, 2, 100_000_000, t0 + 1_000);
  trade(w("SnipB"), true, 2, 100_000_000, t0 + 2_000);
  trade(w("SnipC"), true, 2, 100_000_000, t0 + 4_000);
  trade(w("SnipC"), false, 1, 50_000_000, t0 + 60_000);
  // A late buyer is not early.
  trade(w("Late"), true, 1, 20_000_000, t0 + 30_000);
  // A churner buys and sells back three times.
  for (let i = 0; i < 3; i++) {
    trade(w("Churn"), true, 1, 10_000_000, t0 + 90_000 + i * 1000);
    trade(w("Churn"), false, 1, 10_000_000, t0 + 90_500 + i * 1000);
  }
  // A bump bot buys and sells in one transaction, twice.
  trade(w("Bump"), true, 0.01, 1000, t0 + 100_000, "tx1");
  trade(w("Bump"), false, 0.01, 1000, t0 + 100_000, "tx1");
  trade(w("Bump"), true, 0.01, 1000, t0 + 110_000, "tx2");
  trade(w("Bump"), false, 0.01, 1000, t0 + 110_000, "tx2");
  // Six minutes in, a trade writes down the five-minute numbers.
  trade(w("Late"), true, 0.5, 1_000_000, t0 + 6 * 60_000);
  const f = tape.facts(mint)!;
  assert.equal(f.earlyWallets, 3);
  assert.equal(f.earlyShare, 0.3);
  assert.equal(f.earlyHeld, 0.25);
  assert.equal(f.bumps, 2);
  // The churner's 6 SOL and the bump bot's 0.04 of 15.54 SOL traded both ways.
  assert.equal(f.washShare, 0.389);
  const reborn = new PumpTape();
  reborn.load(tape.snapshot());
  assert.equal(reborn.facts(mint)!.earlyHeld, 0.25);
});

test("a Mayhem Mode launch is read from the create event and its shares are of two billion", async () => {
  const { parsePumpLogs, PumpTape, fromBase58 } = await import("../src/chain/pump.ts");
  // The same real CreateV2 event as above, with is_mayhem_mode (the byte two before the quote mint) switched on.
  const raw = Buffer.from(
    "G3KpTd7rY3YEAAAATWV0YQQAAABNRVRBUAAAAGh0dHBzOi8vaXBmcy5pby9pcGZzL2JhZmtyZWllNTZidjRqMnBxZWh5c2RnbnAzZ2podW5ueDNqb2dlYXR5YW5rNzdqdHJ4cHY2eG1sd3d1QWxz18ddr7sq/rsjufRrIG4CLndr7j7MzZJFIX4pr1J9HnyOhQVUy0f/k4+Vsl7znVnVVk/QM2AY/chxCvLvNavK85lK16L4NnmZGte9MB+mlla1dsuwqdB7XMw4/pNeq8rzmUrXovg2eZka170wH6aWVrV2y7Cp0HtczDj+k17cJNFqAAAAAAAQ2EfjzwMAQDKin1YAAAAAeMX7UdECAACAxqR+jQMABt324e51j94YQl285GzN2rYa/E2DuQ0n/r35KNihi/wAAAVbQewvE0/oSDZZk1EOc+yvWUFcu1gGKlY2RWejfTXPQDKin1YAAAAsAQAAAAAAAAAA",
    "base64",
  );
  const at = raw.indexOf(Buffer.from(fromBase58("MukLDtJ8Cx9DxLbeyLRSWPSposTMWuwHANbuaudpump")));
  assert.ok(at > 0);
  assert.equal(raw[at - 2], 0);
  const [plain] = parsePumpLogs([`Program data: ${raw.toString("base64")}`]) as any[];
  assert.equal(plain.mayhem, undefined);
  raw[at - 2] = 1;
  const [ev] = parsePumpLogs([`Program data: ${raw.toString("base64")}`]) as any[];
  assert.equal(ev.mayhem, true);
  const tape = new PumpTape();
  const now = 1_792_091_400_000;
  tape.apply(ev, now);
  for (const n of ["A", "B", "C"]) tape.apply({ kind: "trade", mint: ev.mint, sol: 1, tokens: 200_000_000, isBuy: true, user: `${n}${"1".repeat(43)}`, ts: ev.ts ?? now, curveSol: 3 }, now);
  const f = tape.facts(ev.mint, now)!;
  assert.equal(f.mayhem, true);
  assert.equal(f.earlyHeld, 0.3);
});

test("first-second wallets that keep sniping one creator are the creator's crew; bots that snipe everything are not", async () => {
  const { PumpTape } = await import("../src/chain/pump.ts");
  const { checkToken } = await import("../src/chain/check.ts");
  const tape = new PumpTape();
  const t0 = Date.now() - 60 * 60_000;
  const dev = `Dev${"1".repeat(41)}`;
  const w = (n: string) => `${n}${"1".repeat(44 - n.length)}`;
  const crew = [w("CrewA"), w("CrewB"), w("CrewC")];
  const bot = w("Bot");
  let i = 0;
  const launch = (creator: string, buyers: string[]) => {
    const mint = `M${i}z`.padEnd(44, "z");
    const at = t0 + i * 60_000;
    i += 1;
    tape.apply({ kind: "create", name: "x", symbol: `X${i}`, mint, creator, ts: at }, at);
    for (const b of buyers) tape.apply({ kind: "trade", mint, sol: 0.5, tokens: 10_000_000, isBuy: true, user: b, ts: at + 1_000, curveSol: 2 }, at);
    return mint;
  };
  // The bot snipes twenty strangers' launches, and the dev's too.
  for (let k = 0; k < 20; k++) launch(w(`Other${k}`), [bot]);
  for (let k = 0; k < 3; k++) launch(dev, [...crew, bot]);
  const last = launch(dev, [...crew, bot]);
  const f = tape.facts(last)!;
  assert.equal(f.creatorCrew, 3);
  assert.equal(f.ringWallets, 3);
  assert.equal(f.serialSnipers, 1);
  const check = checkToken(last, { symbol: "X", facts: f, creatorRecord: tape.creator(dev) });
  assert.equal(check.verdict, "avoid");
  assert.match(check.reasons.join(" "), /creator's own wallets/);
  // A stranger's launch sniped only by the bot has no crew and no ring.
  const g = tape.facts(launch(w("Fresh"), [bot]))!;
  assert.equal(g.creatorCrew, 0);
  assert.equal(g.ringWallets, 0);
  assert.equal(tape.sniper(bot)!.snipes48h, 25);
  // Rebuilt after a restart.
  const reborn = new PumpTape();
  reborn.load(tape.snapshot());
  assert.equal(reborn.facts(last)!.creatorCrew, 3);
});

test("a creator funded by the wallet that funded a row of ruggers is called out; an exchange funding everyone is not", async () => {
  const { PumpTape } = await import("../src/chain/pump.ts");
  const { Lineage } = await import("../src/chain/lineage.ts");
  const { checkToken } = await import("../src/chain/check.ts");
  const tape = new PumpTape();
  const t0 = Date.now() - 3 * 3_600_000;
  const pad = (n: string) => n.padEnd(44, "z");
  let i = 0;
  const launch = (creator: string, dump: boolean) => {
    const mint = pad(`L${i++}x`);
    const at = t0 + i * 60_000;
    tape.apply({ kind: "create", name: "x", symbol: "X", mint, creator, ts: at }, at);
    tape.apply({ kind: "trade", mint, sol: 1, tokens: 1e7, isBuy: true, user: creator, ts: at, curveSol: 1 }, at);
    if (dump) tape.apply({ kind: "trade", mint, sol: 1, tokens: 1e7, isBuy: false, user: creator, ts: at + 30_000, curveSol: 0.1 }, at);
    return mint;
  };
  const boss = pad("Boss");
  const exchange = pad("Exchange");
  const fundedBy: Record<string, string> = {};
  for (const r of ["RugA", "RugB"]) {
    fundedBy[pad(r)] = boss;
    for (let k = 0; k < 3; k++) launch(pad(r), true);
  }
  const fresh = pad("Fresh");
  fundedBy[fresh] = boss;
  const mint = launch(fresh, false);
  // Two strangers who withdrew from the same exchange.
  fundedBy[pad("StrangerA")] = exchange;
  fundedBy[pad("StrangerB")] = exchange;
  for (let k = 0; k < 3; k++) launch(pad("StrangerA"), true);
  const other = launch(pad("StrangerB"), false);
  // A fake RPC: each wallet's one signature is the transfer that funded it; the exchange has a thousand a day.
  const fetchFn = (async (_url: string, init: { body: string }) => {
    const { method, params } = JSON.parse(init.body);
    const now = Math.floor(Date.now() / 1000);
    if (method === "getSignaturesForAddress") {
      const w = params[0] as string;
      if (w === exchange) return Response.json({ result: Array.from({ length: 1000 }, () => ({ signature: "s", blockTime: now - 60 })) });
      if (w === boss) return Response.json({ result: [{ signature: "b", blockTime: now - 60 }] });
      return Response.json({ result: [{ signature: `sig:${w}`, blockTime: now - 600 }] });
    }
    if (method === "getTransaction") {
      const w = String(params[0]).slice(4);
      const source = fundedBy[w];
      return Response.json({ result: { transaction: { message: { instructions: [{ program: "system", parsed: { type: "transfer", info: { source, destination: w, lamports: 1e9 } } }] } } } });
    }
    return Response.json({ result: null });
  }) as unknown as typeof fetch;
  const lin = new Lineage(tape, fetchFn);
  for (const w of Object.keys(fundedBy)) await lin.trace(w);
  const v = lin.view(fresh)!;
  assert.equal(v.funder, boss);
  assert.equal(v.funderIsHot, false);
  assert.equal(v.siblings.length, 2);
  assert.equal(v.siblingDumped48h, 6);
  const c = checkToken(mint, { symbol: "X", facts: tape.facts(mint)!, creatorRecord: tape.creator(fresh) }, { lineage: v });
  assert.equal(c.verdict, "avoid");
  assert.match(c.reasons[0]!, /funded 2 other launchers; they dumped 6 of their 6 launches/);
  const s = lin.view(pad("StrangerB"))!;
  assert.equal(s.funderIsHot, true);
  assert.equal(s.siblings.length, 0);
  assert.notEqual(checkToken(other, { symbol: "X", facts: tape.facts(other)!, creatorRecord: tape.creator(pad("StrangerB")) }, { lineage: s }).verdict, "avoid");
  // Kept across a restart.
  const again = new Lineage(tape, fetchFn);
  again.load(lin.snapshot());
  assert.equal(again.view(fresh)!.siblings.length, 2);
});

test("the bot's x-ray reads the same in English and Chinese, every reason translated", async () => {
  const { xrayMessage } = await import("../src/telegram.ts");
  const { inLang } = await import("../src/tg-i18n.ts");
  const x = {
    mint: "M",
    symbol: "LOB",
    check: {
      verdict: "avoid" as const,
      reasons: ["3 of the wallets in the first 5 seconds keep sniping this creator's other launches: they are the creator's own wallets", "at least 41% of the trading is wallets selling back what they just bought: volume, not holders"],
      notes: ["who funded the creator is not traced yet: it is queued"],
      facts: { ageMin: 20, earlyWallets: 8, earlyHeldPct: 23, churnPct: 41, bumps: 12, creatorCrew: 3, ringWallets: 2, serialSnipers: 3 },
    },
    early: [{ bought: 0.2 }, { bought: 0.12 }],
    funding: { funder: "Boss1111111111111111111111111111111111111111", funderIsHot: false, siblings: [1, 2, 3, 4], siblingLaunches48h: 19, siblingDumped48h: 17 },
  };
  const en = inLang("en", () => xrayMessage(x));
  assert.match(en, /🔴 <b>\$LOB<\/b> · <b>AVOID<\/b>/);
  assert.match(en, /8 wallets took 32%, still hold 23%/);
  assert.match(en, /funded 4 other creators, 17 dumps in 48h/);
  const zh = inLang("zh", () => xrayMessage(x));
  assert.match(zh, /远离/);
  assert.match(zh, /它们就是开发者自己的小号/);
  assert.match(zh, /刷量/);
  assert.match(zh, /已排队/);
  assert.doesNotMatch(zh, /wallets|creator/);
});

test("a caution x-ray leads with the odds and the coin's own record, and the word comes last, in both languages", async () => {
  const { xrayMessage } = await import("../src/telegram.ts");
  const { inLang } = await import("../src/tg-i18n.ts");
  const facts = { ageMin: 37, earlyWallets: 0, earlyHeldPct: 0, churnPct: 43, bumps: 0, creatorCrew: 0, ringWallets: 0, serialSnipers: 0, top5BuyingPct: 72 };
  const make = (reasons: string[], odds: object | null, f = facts) => ({ mint: "M", symbol: "KAREN", check: { verdict: "caution" as const, reasons, notes: [], facts: f, odds: odds as never }, early: [], funding: null });
  const karen = make(
    ["the creator sold 100% of their own bag", "this creator dumped 76 of their 76 launches in 48 hours, usually 0 min after launch", "18 of the wallets in the first 5 seconds keep sniping this creator's other launches: they are the creator's own wallets", "14 of the first-second wallets have sniped launches together before: one operator", "16 wallets bought 40% of the supply in the launch block and have sold 100% of it", "4 serial snipers got in first: wallets that buy launches in the first seconds to sell to whoever comes next", "at least 43% of the trading is wallets selling back what they just bought: volume, not holders"],
    { at: "5min", run: 0.02, vsAverage: 0.7, devDumps: null },
  );
  const { setSolUsd } = await import("../src/chain/price.ts");
  setSolUsd(72);
  const en = inLang("en", () => xrayMessage(karen));
  assert.doesNotMatch(en.split("\n")[0]!, /CAUTION/);
  assert.match(en, /Odds at minute 5: 2\.0% to pass \$6\.1K market cap/);
  assert.match(en, /5 wallets did 72% of the buying/);
  assert.match(en, /Worse than usual<\/b>\n• 18 of the wallets[^\n]*\n• this creator dumped 76 of their 76/);
  // A launch bundle that sold out is worse than usual (13 Dec data: 11% reach 2x against 26% with no bundle).
  assert.match(en, /• this creator dumped 76 of their 76[^\n]*\n• 16 wallets bought 40% of the supply in the launch block and have sold 100% of it/);
  assert.match(en, /buyers:<\/b> dev sold 100%, sniper ring 14, serial snipers 4, at least 43% churn/);
  assert.match(en, /Verdict: CAUTION/);
  assert.doesNotMatch(inLang("zh", () => xrayMessage(karen)), /wallets|creator|buyers|Odds|Verdict|bundle|churn|sold/);
  // Nothing of its own, and it ran: the high and when it was made, no thin-buying line once settled.
  const ran = inLang("en", () => xrayMessage(make(["the creator has sold 31% of their own bag"], { run: 0.82, vsAverage: 30.4, devDumps: 0.35, settled: { ran: true, peakSol: 3472, afterMin: 580 } })));
  assert.match(ran, /Highest so far: \$250K market cap, 10 h after launch \(odds at minute 5: 82%\)/);
  assert.match(ran, /Worse than usual:<\/b> nothing found/);
  assert.doesNotMatch(ran, /of the buying/);
  setSolUsd(null);
  assert.match(inLang("en", () => xrayMessage(karen)), /to pass 85 SOL market cap/);
  // An avoid keeps its word on the first line and its reasons in one list.
  const av = inLang("en", () => xrayMessage({ ...karen, check: { ...karen.check, verdict: "avoid" as const } }));
  assert.match(av.split("\n")[0]!, /🔴.*AVOID/);
  assert.match(av, /• the creator sold 100%/);
  assert.doesNotMatch(av, /Worse than usual/);
});

test("a sibling node on the private network gets the holder allowance for the check; the internet does not", async () => {
  const { tape } = await import("../src/chain/pump.ts");
  const enclosure = new Enclosure({ node: { id: "north.zoo", identity: Identity.generate(), operator: "op" }, keeper: "keeper", tools: [], agents: [] });
  const server = createNodeServer({ enclosure });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const mint = "Peer".padEnd(44, "z");
  tape.apply({ kind: "create", name: "p", symbol: "P", mint, creator: "Dev".padEnd(44, "z"), ts: Date.now() });
  try {
    const peer = (await (await fetch(`${base}/v1/check/${mint}`)).json()) as { access: { tier: string }; verdict: string };
    assert.equal(peer.access.tier, "holder");
    const outside = (await (await fetch(`${base}/v1/check/${mint}`, { headers: { "x-forwarded-for": "203.0.113.9" } })).json()) as { access: { tier: string } };
    assert.equal(outside.access.tier, "free");
    const xray = (await (await fetch(`${base}/v1/xray/${mint}`)).json()) as { symbol: string; early: unknown[]; check: { verdict: string } };
    assert.equal(xray.symbol, "P");
    assert.deepEqual(xray.early, []);
  } finally {
    server.close();
  }
});

test("a sniper who sells in the PumpSwap pool after graduation no longer counts as holding", async () => {
  const { PumpTape } = await import("../src/chain/pump.ts");
  const tape = new PumpTape();
  const t0 = Date.now() - 60 * 60_000;
  const mint = "Grad".padEnd(44, "z");
  const sniper = "Snipe".padEnd(44, "z");
  const pool = "Pool".padEnd(44, "z");
  tape.apply({ kind: "create", name: "g", symbol: "G", mint, creator: "Dev".padEnd(44, "z"), ts: t0 }, t0);
  for (const u of [sniper, "Other".padEnd(44, "z")]) tape.apply({ kind: "trade", mint, sol: 3, tokens: 150_000_000, isBuy: true, user: u, ts: t0 + 1_000, curveSol: 6 }, t0);
  assert.equal(tape.facts(mint)!.earlyHeld, 0.3);
  tape.apply({ kind: "complete", mint }, t0 + 30 * 60_000);
  tape.apply({ kind: "pool", mint, pool }, t0 + 30 * 60_000);
  tape.apply({ kind: "swap", pool, isBuy: false, sol: 9, tokens: 150_000_000, user: sniper, ts: t0 + 31 * 60_000, poolSol: 80 }, t0 + 31 * 60_000);
  assert.equal(tape.facts(mint)!.earlyHeld, 0.15);
  assert.ok(tape.earlyOf(mint)!.find((e) => e.wallet === sniper)!.exitSec! > 0);
});

test("LaunchLab and Meteora's curve are read from real mainnet transactions: the trader, the token, what moved", async () => {
  const { readFileSync } = await import("node:fs");
  const { fromRpc, parseLaunchpads } = await import("../src/chain/launchpads.ts");
  const { fromBase58, PumpTape } = await import("../src/chain/pump.ts");
  const fixtures = JSON.parse(readFileSync(new URL("./fixtures/launchpads.json", import.meta.url), "utf8")) as Array<{ what: string; tx: any }>;
  const parse = (what: string, ts = 0) => parseLaunchpads(fromRpc(fixtures.find((f) => f.what === what)!.tx, fromBase58), ts) as any[];
  const { setSolUsd } = await import("../src/chain/price.ts");
  const { setQuoteUsd } = await import("../src/chain/quotes.ts");
  // Both LaunchLab curves trade against a token other than SOL: unpriced, their trades are not read at all.
  setSolUsd(null);
  assert.equal(parse("ll:sell").filter((e) => e.kind === "trade").length, 0);
  // Priced, their amounts are read in SOL at that token's price.
  setSolUsd(100);
  setQuoteUsd("ysPp2Bt2j2UQu2tZwtSJz7JxyrmQ8GJcNJE5NyDoS5a", 1);
  setQuoteUsd("4sWNB8zGWHkh6UnmwiEtzNxL4XrN7uK9tosbESbJFfVs", 0.5);

  // LaunchLab, a token with a 1% transfer fee: the seller paid 3,013,119 from their account, the curve got 1% less.
  const [sell] = parse("ll:sell");
  assert.equal(sell.kind, "trade");
  assert.equal(sell.isBuy, false);
  assert.equal(sell.user, "CogH8XVFdLBkYpdJH8CHoJKrBZxwuU95LFvQCeWYbm6N");
  assert.equal(sell.mint, "F69v8Ah1uTejFJwUDzZFoJkkH3J1QmDeEyJzvaTK2KLV");
  assert.ok(Math.abs(sell.tokens - 3_013_119.18) < 0.01);
  // 19.92 of a $1 token at SOL $100, not 19.92 SOL.
  assert.ok(Math.abs(sell.sol - 0.1992) < 0.0001);
  // Paired with a token other than SOL: no curve in SOL.
  assert.equal(sell.curveSol, null);
  const [buy] = parse("ll:buy");
  assert.equal(buy.isBuy, true);
  assert.equal(buy.user, "9mNmRTg3BLRtXrsM3pxAvqEFU5uh9ZtrVU6jDAf6gfhs");
  assert.ok(Math.abs(buy.tokens - 9_506_726.22) < 0.01);
  assert.ok(Math.abs(buy.sol - 4.9034) < 0.001);
  setSolUsd(null);

  // Meteora: the launch, then the first buy, routed through a temporary account closed in the same transaction.
  const [create] = parse("dbc:create", 1_000);
  assert.deepEqual(create, { kind: "create", venue: "dbc", name: "VAK", symbol: "VAK", mint: "3UNs3RobwhxDqRcYAgNV5fKKdCf4sJPCfeh3CSDBRYbt", creator: "GDEUpEgzz3w6uff4pLAHjt94QdaWnn5jWaehU2G7yruo", ts: 1_000, supply: 1_000_000_000 });
  const [first] = parse("dbc:buy", 3_000);
  assert.equal(first.user, "8TPACXaKotSZ7WXktfmKDRhgoypyGXNzo1ctr2YBzxLc");
  assert.equal(first.sol, 0.5);
  assert.ok(Math.abs(first.curveSol - 0.5213) < 0.001);

  // On the tape: an x-ray like any pump.fun launch, but kept out of the judges' pump.fun-only night and record.
  const tape = new PumpTape();
  const now = Date.now();
  tape.apply({ ...(create as any), ts: now - 60_000 }, now);
  tape.apply({ ...first, ts: now - 58_000 }, now);
  const f = tape.facts(create.mint, now)!;
  assert.equal(f.venue, "dbc");
  assert.equal(f.buyers, 1);
  assert.equal(f.earlyWallets, 1);
  assert.equal(f.curveSol, null);
  assert.equal(tape.launches(10, now).length, 0);
  assert.equal(tape.token(create.mint, now)!.creator, "GDEUpEgzz3w6uff4pLAHjt94QdaWnn5jWaehU2G7yruo");
});

test("a DAMM v2 pool against WBTC, from a real mainnet transaction: read in SOL at WBTC's price once the pool is followed", async () => {
  const { readFileSync } = await import("node:fs");
  const { fromRpc, parseLaunchpads } = await import("../src/chain/launchpads.ts");
  const { fromBase58 } = await import("../src/chain/pump.ts");
  const { setSolUsd } = await import("../src/chain/price.ts");
  const { followQuotePool, setQuoteUsd } = await import("../src/chain/quotes.ts");
  const fixtures = JSON.parse(readFileSync(new URL("./fixtures/launchpads.json", import.meta.url), "utf8")) as Array<{ what: string; tx: any }>;
  const parse = () => parseLaunchpads(fromRpc(fixtures.find((f) => f.what === "damm:wbtc")!.tx, fromBase58), 0) as any[];
  const pool = "91b1aAtR5vYuc1EDYcAWQg8gvFWbdLCKpLzKFZQp3nPE";
  const WBTC = "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh";
  // Not followed: no SOL side, nothing read.
  assert.equal(parse().length, 0);
  setSolUsd(100);
  setQuoteUsd(WBTC, 90_000);
  followQuotePool(pool, WBTC, (async () => new Response("{}")) as typeof fetch);
  const [buy] = parse();
  assert.equal(buy.venue, "damm");
  assert.equal(buy.pool, pool);
  assert.equal(buy.isBuy, true);
  assert.equal(buy.mint, "3WYmcE3JC61otswaiD1nJw9zg8etxtrYWHRqsxm8ETCH");
  // 0.00001864 WBTC in at $90,000 with SOL at $100.
  assert.ok(Math.abs(buy.sol - 0.016776) < 0.0001);
  // The pool's WBTC side after the trade, 0.20258721 WBTC, in SOL.
  assert.ok(Math.abs(buy.poolSol - 182.3285) < 0.01);
  setSolUsd(null);
});

test("a coin launched straight into a Raydium pool, from real mainnet transactions: the opener, then buys and sells", async () => {
  const { readFileSync } = await import("node:fs");
  const { fromRpc, LAUNCHLAB_PROGRAM, parseLaunchpads } = await import("../src/chain/launchpads.ts");
  const { fromBase58, PumpTape } = await import("../src/chain/pump.ts");
  const fixtures = JSON.parse(readFileSync(new URL("./fixtures/raydium.json", import.meta.url), "utf8")) as Array<{ what: string; tx: any }>;
  const raw = (what: string) => fromRpc(fixtures.find((f) => f.what === what)!.tx, fromBase58);
  const parse = (what: string, ts = 0) => parseLaunchpads(raw(what), ts) as any[];
  const mint = "CcpN5RXTEjbRqbtuHoxyiMZorzsghbfpeyYQjSvTgS27";

  // AMM v4: initialize2 run from inside a fair-launch program; the wallet that signed opened the pool.
  const [create] = parse("amm:create", 1_000);
  assert.deepEqual(create, { kind: "create", venue: "raydium", name: "", symbol: "", mint, creator: "HTzhUPE8jXxLgugWkK8RACVihaRjizmSHcQkG3yTHaXP", ts: 1_000, pool: "4P4WjRDEihtBCa4M1Fnrvf1f9JuLspqzo1smCR1Mnr7v" });
  const [buy] = parse("amm:buy", 2_000);
  assert.deepEqual([buy.kind, buy.venue, buy.mint, buy.user, buy.isBuy, buy.sol, buy.tokens], ["trade", "raydium", mint, "3YL3aEtLy5XAKeugG4AQLprJvjZG5JxAjsWt2Nx5vPuW", true, 2, 1_105_911.932868]);
  // A bot routing through the pool is a buyer too: SOL went in, tokens came out to its account.
  const [arb] = parse("amm:arb");
  assert.equal(arb.user, "CatyeC3LgBxub7HcpW2n7cZZZ66CUKdcZ8DzHucHrSiP");
  assert.equal(arb.isBuy, true);
  // A sell: the seller is whoever owns the account the tokens left, not the wallet that paid the fee.
  const [sell] = parse("amm:sell", 3_000);
  assert.deepEqual([sell.isBuy, sell.user, sell.sol, sell.tokens], [false, "FvdJ5oieRkfz8BZhfvWSQvo2XnrXUHgqUrSQCzQEnxK2", 0.104783235, 44_290.235504]);

  // CPMM: the pool opens with SOL as token 0; the coin is the other side.
  const [cpmm] = parse("cpmm:create");
  assert.equal(cpmm.venue, "cpmm");
  assert.equal(cpmm.mint, "2yPZkA68pCYJJc2SeJVzAG886MsQrBopPZ31K7ZjNKCt");
  assert.equal(cpmm.creator, "7Fih4YdXE9R2UQp7ypRFztz3FFijJjGRuC6qxBjP7mct");
  assert.equal(cpmm.pool, "GdTEWLhzhmNJnY8wR2MGNBRSZ2oz94qzYNEq3VVKmRED");
  const [cbuy] = parse("cpmm:buy");
  assert.deepEqual([cbuy.isBuy, cbuy.user, cbuy.mint], [true, "CUkKyTN2GnkLKSucTF24qjhFn6jgSDAUQHF3RzLKhsZf", cpmm.mint]);
  const [csell] = parse("cpmm:sell");
  assert.deepEqual([csell.isBuy, csell.user, csell.sol, csell.tokens], [false, "DLCgPvxKkHU5QLeJmt9LEGxDAQbeujNvomyUND6Ljrb5", 0.060600798, 208_924_792.069987]);

  // A pool opened in a transaction that runs a launchpad is a coin graduating, not a launch.
  const grad = raw("amm:create");
  grad.ixs.push({ program: LAUNCHLAB_PROGRAM, accounts: [], data: Buffer.alloc(0) });
  assert.equal(parseLaunchpads(grad, 0).length, 0);

  // On the tape: the dev and the first buyers like any launch, counted apart, and out of the pump.fun-only lists.
  const tape = new PumpTape();
  const now = Date.now();
  tape.apply({ ...(create as any), ts: now - 60_000 }, now);
  tape.apply({ ...buy, ts: now - 59_000 }, now);
  tape.apply({ ...sell, ts: now - 58_000 }, now);
  const f = tape.facts(mint, now)!;
  assert.equal(f.venue, "raydium");
  assert.equal(f.buyers, 1);
  assert.equal(tape.seen.raydium, 1);
  assert.equal(tape.launches(10, now).length, 0);
  assert.equal(tape.token(mint, now)!.creator, "HTzhUPE8jXxLgugWkK8RACVihaRjizmSHcQkG3yTHaXP");

  // A Raydium trade in a coin the tape knows from pump.fun is its graduated pool: it does not count.
  const pump = "Pump".padEnd(40, "x") + "pump";
  tape.apply({ kind: "create", name: "P", symbol: "P", mint: pump, creator: "Dev".padEnd(44, "d"), ts: now - 60_000 }, now);
  tape.apply({ ...buy, mint: pump, ts: now - 50_000 }, now);
  assert.equal(tape.facts(pump, now)!.buyers, 0);
});

test("a Raydium launch gets its name, symbol and real supply from the chain afterwards, quietly", async () => {
  const { metadataAddress, PoolMetaQueue, readPoolMeta } = await import("../src/chain/poolMeta.ts");
  const { PumpTape } = await import("../src/chain/pump.ts");
  const mint = "CcpN5RXTEjbRqbtuHoxyiMZorzsghbfpeyYQjSvTgS27";
  // Checked against @solana/web3.js findProgramAddressSync.
  const pda = metadataAddress(mint);
  assert.equal(pda, "DRWGqUijx42TGTXisXiqE567pqcRorkrdmevmnXjLpH9");
  const str = (x: string, pad: number) => {
    const b = Buffer.alloc(4 + pad);
    b.writeUInt32LE(pad);
    b.write(x, 4);
    return b;
  };
  const metaAccount = Buffer.concat([Buffer.from([4]), Buffer.alloc(64), str("Beaver Coin", 32), str("BVR", 10), str("https://x", 200)]).toString("base64");
  const calls: string[] = [];
  const rpc = async <T,>(method: string, params: unknown[]): Promise<T | null> => {
    const addr = params[0] as string;
    calls.push(`${method}:${addr}`);
    if (addr === mint) return { value: { data: { parsed: { info: { supply: "420690000000000", decimals: 6 } } } } } as T;
    if (addr === pda) return { value: { data: [metaAccount, "base64"] } } as T;
    return null;
  };
  assert.deepEqual(await readPoolMeta(mint, rpc), { supply: 420_690_000, name: "Beaver Coin", symbol: "BVR" });

  // Token-2022 with its metadata extension: no second read.
  calls.length = 0;
  const t22 = async <T,>(): Promise<T | null> => ({ value: { data: { parsed: { info: { supply: "1000000000", decimals: 9, extensions: [{ extension: "tokenMetadata", state: { name: "Two", symbol: "TWO" } }] } } } } }) as T;
  assert.deepEqual(await readPoolMeta(mint, t22), { supply: 1, name: "Two", symbol: "TWO" });

  // An RPC that throws or answers nothing: nothing filled, nothing thrown.
  assert.deepEqual(await readPoolMeta(mint, async () => { throw new Error("down"); }), {});
  assert.deepEqual(await readPoolMeta(mint, async () => null), {});

  // On the tape: the launch is recorded first, the read fills it in later; market cap uses the real supply.
  const tape = new PumpTape();
  const queue = new PoolMetaQueue(rpc, (m, meta) => void tape.fillMeta(m, meta), 0);
  tape.onPoolLaunch = (m) => queue.add(m);
  const now = Date.now();
  tape.apply({ kind: "create", venue: "raydium", name: "", symbol: "", mint, creator: "HTzhUPE8jXxLgugWkK8RACVihaRjizmSHcQkG3yTHaXP", ts: now - 60_000, pool: "4P4WjRDEihtBCa4M1Fnrvf1f9JuLspqzo1smCR1Mnr7v" }, now);
  assert.equal(tape.token(mint, now)!.symbol, "");
  while (queue.pending) await new Promise((r) => setTimeout(r, 5));
  assert.equal(tape.token(mint, now)!.name, "Beaver Coin");
  assert.equal(tape.token(mint, now)!.symbol, "BVR");
  tape.apply({ kind: "trade", venue: "raydium", mint, user: "B".padEnd(44, "b"), isBuy: true, sol: 1, tokens: 1_000_000, ts: now - 50_000, curveSol: null }, now);
  // 1 SOL for a million tokens of 420.69 million: 420.69 SOL, not the 1,000 a billion would make it.
  assert.ok(Math.abs((tape as any).tokens.get(mint).capPeak - 420.69) < 0.01);

  // A failed read leaves the billion.
  const tape2 = new PumpTape();
  const q2 = new PoolMetaQueue(async () => { throw new Error("down"); }, (m, meta) => void tape2.fillMeta(m, meta), 0);
  tape2.onPoolLaunch = (m) => q2.add(m);
  tape2.apply({ kind: "create", venue: "cpmm", name: "", symbol: "", mint, creator: "C".padEnd(44, "c"), ts: now - 60_000, pool: "GdTEWLhzhmNJnY8wR2MGNBRSZ2oz94qzYNEq3VVKmRED" }, now);
  while (q2.pending) await new Promise((r) => setTimeout(r, 5));
  tape2.apply({ kind: "trade", venue: "cpmm", mint, user: "B".padEnd(44, "b"), isBuy: true, sol: 1, tokens: 1_000_000, ts: now - 50_000, curveSol: null }, now);
  assert.ok(Math.abs((tape2 as any).tokens.get(mint).capPeak - 1000) < 0.01);
});

test("Raydium pools a launch opened survive a restart, and stay out of the PumpSwap lane", async () => {
  const { PumpTape, fromBase58 } = await import("../src/chain/pump.ts");
  const { raydiumFollower } = await import("../src/chain/stream.ts");
  const now = Date.now();
  const tape = new PumpTape();
  const pool = "4P4WjRDEihtBCa4M1Fnrvf1f9JuLspqzo1smCR1Mnr7v";
  const old = "GdTEWLhzhmNJnY8wR2MGNBRSZ2oz94qzYNEq3VVKmRED";
  tape.apply({ kind: "create", venue: "raydium", name: "", symbol: "", mint: "CcpN5RXTEjbRqbtuHoxyiMZorzsghbfpeyYQjSvTgS27", creator: "H".padEnd(44, "h"), ts: now - 3_600_000, pool }, now);
  tape.apply({ kind: "create", venue: "cpmm", name: "", symbol: "", mint: "2yPZkA68pCYJJc2SeJVzAG886MsQrBopPZ31K7ZjNKCt", creator: "C".padEnd(44, "c"), ts: now - 49 * 3_600_000, pool: old }, now);
  const restored = new PumpTape();
  restored.load(tape.snapshot(), now);
  assert.deepEqual(restored.raydiumPools(now), [{ pool, venue: "raydium", createdAt: now - 3_600_000 }]);
  assert.deepEqual(restored.poolAddresses(), []);
  const f = raydiumFollower(restored);
  assert.equal(f.pools.size, 1);
  const tx = { transaction: { message: { accountKeys: [new Uint8Array(fromBase58(pool))], instructions: [] } }, meta: {} } as any;
  assert.equal(f.wanted(tx, []), true);
  assert.equal(f.wanted({ transaction: { message: { accountKeys: [new Uint8Array(fromBase58(old))], instructions: [] } }, meta: {} } as any, []), false);
});

test("the stream's own transaction format reads the same as the RPC's", async () => {
  const { readFileSync } = await import("node:fs");
  const { fromRpc, fromYellowstone, parseLaunchpads } = await import("../src/chain/launchpads.ts");
  const { fromBase58 } = await import("../src/chain/pump.ts");
  const read = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8")) as Array<{ what: string; tx: any }>;
  const fixtures = [...read("launchpads.json"), ...read("raydium.json")];
  for (const { what, tx } of fixtures) {
    // The same transaction as Yellowstone sends it: keys and data as bytes, address-table keys apart.
    const ix = (i: any) => ({ programIdIndex: i.programIdIndex, accounts: Uint8Array.from(i.accounts), data: new Uint8Array(fromBase58(i.data)) });
    const bal = (b: any) => ({ accountIndex: b.accountIndex, mint: b.mint, owner: b.owner, uiTokenAmount: { decimals: b.uiTokenAmount.decimals, uiAmount: b.uiTokenAmount.uiAmount ?? 0 } });
    const ys = {
      transaction: { message: { accountKeys: tx.transaction.message.accountKeys.map((k: string) => new Uint8Array(fromBase58(k))), instructions: tx.transaction.message.instructions.map(ix) } },
      meta: {
        innerInstructions: (tx.meta.innerInstructions ?? []).map((g: any) => ({ index: g.index, instructions: g.instructions.map(ix) })),
        loadedWritableAddresses: (tx.meta.loadedAddresses?.writable ?? []).map((k: string) => new Uint8Array(fromBase58(k))),
        loadedReadonlyAddresses: (tx.meta.loadedAddresses?.readonly ?? []).map((k: string) => new Uint8Array(fromBase58(k))),
        preTokenBalances: (tx.meta.preTokenBalances ?? []).map(bal),
        postTokenBalances: (tx.meta.postTokenBalances ?? []).map(bal),
      },
    };
    assert.deepEqual(parseLaunchpads(fromYellowstone(ys)!, 5), parseLaunchpads(fromRpc(tx, fromBase58), 5), what);
  }
});

test("a wallet is a point on the curve; a launchpad's authority, owning its vault, is not", async () => {
  const { isOnCurve } = await import("../src/chain/curve.ts");
  const { fromBase58 } = await import("../src/chain/pump.ts");
  // Meteora's and LaunchLab's pool authorities, from the mainnet fixtures: they own the curves' vaults.
  assert.equal(isOnCurve(fromBase58("FhVo3mqL8PW5pH5U2CN4XE33DokiyZnUwuGpH2hmHLuM")), false);
  assert.equal(isOnCurve(fromBase58("WLHv2UAZm6z4KyaaELi5pjdbJh6RESMva1Rnn8pJVVh")), false);
  // Traders' wallets.
  assert.equal(isOnCurve(fromBase58("CogH8XVFdLBkYpdJH8CHoJKrBZxwuU95LFvQCeWYbm6N")), true);
  assert.equal(isOnCurve(fromBase58("8TPACXaKotSZ7WXktfmKDRhgoypyGXNzo1ctr2YBzxLc")), true);
});

test("the record's five-minute reading is taken between 5 and 10 minutes in, never from a late first trade", async () => {
  const { PumpTape } = await import("../src/chain/pump.ts");
  const now = Date.now();
  const day = 30 * 3_600_000;
  const tape = new PumpTape();
  const w = (n: string) => n.padEnd(44, "z");
  const launch = (mint: string, laterTradeMin: number) => {
    const t0 = now - day;
    tape.apply({ kind: "create", name: "x", symbol: "X", mint, creator: w(`Dev${mint}`), ts: t0 }, t0);
    for (const s of ["SnipeA", "SnipeB"]) tape.apply({ kind: "trade", mint, sol: 1, tokens: 150_000_000, isBuy: true, user: w(s), ts: t0 + 1_000, curveSol: 1 }, t0);
    tape.apply({ kind: "trade", mint, sol: 0.1, tokens: 1_000, isBuy: true, user: w("Late"), ts: t0 + laterTradeMin * 60_000, curveSol: 1 }, t0);
  };
  launch(w("OnTime"), 6);
  launch(w("Stale"), 600);
  const r = tape.checkRecord(now);
  assert.equal(r.signals.stillTrading.n, 1, "only the token traded 6 minutes in has a reading");
  assert.equal(r.signals.insidersHold25.n, 1);
});

test("a guest's contact is a link people can open, to X, Telegram or GitHub only", async () => {
  const { contactUrl } = await import("../src/guests.ts");
  assert.equal(contactUrl("@sniff_dev"), "https://x.com/sniff_dev");
  assert.equal(contactUrl("twitter.com/sniff_dev"), "https://x.com/sniff_dev");
  assert.equal(contactUrl("https://t.me/sniffbot"), "https://t.me/sniffbot");
  assert.equal(contactUrl("github.com/sniff-labs/"), "https://github.com/sniff-labs");
  assert.equal(contactUrl("https://evil.example/claim"), false);
  assert.equal(contactUrl("x.com/a/status/1"), false);
  assert.equal(contactUrl("javascript:alert(1)"), false);
});

test("an X account reused across launches whose devs sold within minutes is named in the check, a famous tweet is not", async () => {
  const { socialsOf, SocialsRegistry } = await import("../src/chain/socials.ts");
  const { PumpTape } = await import("../src/chain/pump.ts");
  const { checkToken } = await import("../src/chain/check.ts");
  assert.deepEqual(socialsOf({ twitter: "https://x.com/elonmusk/status/2111734982611751330" }), [], "someone's tweet is not the token's account");
  assert.equal(socialsOf({ twitter: "https://twitter.com/RugCrew_" })[0]!.key, "x:@rugcrew_");
  assert.equal(socialsOf({ twitter: "https://x.com/i/communities/1912345678901234567" })[0]!.kind, "x-community");
  assert.equal(socialsOf({ telegram: "https://t.me/rugcrewchat" })[0]!.key, "telegram:rugcrewchat");
  assert.deepEqual(socialsOf({ twitter: "javascript:alert(1)", telegram: "https://evil.example/t" }), []);

  const tape = new PumpTape();
  const now = Date.now();
  const pad = (s: string) => s.padEnd(44, "z");
  const meta = (handle: string) => ({ twitter: `https://x.com/${handle}` });
  // One X account on four launches by four fresh wallets; three of them sold everything in the first minute.
  const reg = new SocialsRegistry(tape, (async (url: string) => Response.json(meta(String(url).includes("Clean") ? "honestdev" : "RugCrew_"))) as unknown as typeof fetch);
  for (let i = 0; i < 4; i++) {
    const mint = pad(`Rug${i}x`);
    // Three devs: the first two launches came from the same wallet (more devs than that reads as a borrowed account).
    const dev = pad(`Dev${Math.max(1, i)}x`);
    const at = now - (60 - i) * 60_000;
    tape.apply({ kind: "create", name: "r", symbol: `R${i}`, mint, creator: dev, ts: at, uri: `https://ipfs.io/ipfs/Qm${"a".repeat(44)}${i}` }, at);
    tape.apply({ kind: "trade", mint, sol: 1, tokens: 1e7, isBuy: true, user: dev, ts: at, curveSol: 1 }, at);
    if (i < 3) tape.apply({ kind: "trade", mint, sol: 1, tokens: 1e7, isBuy: false, user: dev, ts: at + 40_000, curveSol: 0.1 }, at);
    await reg.read(mint, `https://ipfs.io/ipfs/Qm${"a".repeat(44)}${i}`);
  }
  const fresh = pad("Rug3x");
  const [linked] = reg.forMint(fresh);
  assert.equal(linked!.social.label, "@RugCrew_");
  assert.equal(linked!.launches, 3, "the other launches, not this one");
  assert.equal(linked!.fastDumps, 3);
  // The account alone ties nothing on chain: never more than caution (anyone can paste anyone's link).
  const c = checkToken(fresh, { symbol: "R3", facts: tape.facts(fresh)!, creatorRecord: tape.creator(pad("Dev3x")) }, { socials: reg.forMint(fresh) });
  assert.notEqual(c.verdict, "avoid");
  assert.ok(c.reasons.includes("the X account this token links to (@RugCrew_) is also on 3 other launches from the last 48 hours; their dev sold within 5 minutes on 3"), c.reasons.join(" | "));
  assert.ok(c.codes.includes("socials_reused"));
  assert.deepEqual([...linked!.dumpDevs!].sort(), [pad("Dev1x"), pad("Dev2x")].sort());
  // The same account plus a funder that paid this dev and one of the dumping devs: one operator, avoid, said why.
  const lineage = { creator: pad("Dev3x"), funder: pad("Fund3x"), funderIsHot: false, funderLabel: null, funderService: null, siblings: [{ wallet: pad("Dev1x"), launches48h: 2, dumped: 2 }], siblingLaunches48h: 2, siblingDumped48h: 2, tracedAt: now };
  const tied = checkToken(fresh, { symbol: "R3", facts: tape.facts(fresh)!, creatorRecord: tape.creator(pad("Dev3x")) }, { socials: reg.forMint(fresh), lineage });
  assert.equal(tied.verdict, "avoid");
  const op = tied.reasons.find((r) => r.startsWith("one operator:"));
  assert.match(op ?? "", /\(@RugCrew_\) is also on 3 other launches .* and 1 of those devs is tied to this dev on chain \(same funder\)$/);
  assert.equal(tied.codes[tied.reasons.indexOf(op!)], "socials_operator");
  // An exchange that paid both ties no one: back to caution.
  const viaExchange = checkToken(fresh, { symbol: "R3", facts: tape.facts(fresh)!, creatorRecord: tape.creator(pad("Dev3x")) }, { socials: reg.forMint(fresh), lineage: { ...lineage, funderIsHot: true } });
  assert.notEqual(viaExchange.verdict, "avoid");
  // The operator graph (on-chain ties only) holding a dumping dev: one operator too; a group at the member cap is too broad.
  const graph = { id: pad("Dev2x"), creators: 2, members: [pad("Dev2x"), pad("Dev3x")], launches: 2, dumped: 1, accounts: [], ties: { print: 1 }, near: [], firstSeen: now };
  const byGraph = checkToken(fresh, { symbol: "R3", facts: tape.facts(fresh)!, creatorRecord: tape.creator(pad("Dev3x")) }, { socials: reg.forMint(fresh), graph });
  assert.equal(byGraph.verdict, "avoid");
  assert.match(byGraph.reasons.join(" "), /tied to this dev on chain \(the same private launch tool\)/);
  const broad = checkToken(fresh, { symbol: "R3", facts: tape.facts(fresh)!, creatorRecord: tape.creator(pad("Dev3x")) }, { socials: reg.forMint(fresh), graph: { ...graph, tooBroad: true } });
  assert.notEqual(broad.verdict, "avoid");
  // A group held only by an account edge is no group: accounts never join (opgraph), and an account tie is not on chain.
  const accountOnly = checkToken(fresh, { symbol: "R3", facts: tape.facts(fresh)!, creatorRecord: tape.creator(pad("Dev3x")) }, { socials: reg.forMint(fresh), graph: { ...graph, ties: { account: 2 } } });
  assert.notEqual(accountOnly.verdict, "avoid");
  assert.equal(reg.reused()[0]!.fastDumps, 3);
  // A coin named after the account it links to is about that account: @chatgpt on ChatGPT coins is never listed.
  for (let i = 0; i < 3; i++) {
    const mint = pad(`Gpt${i}x`);
    const at = now - (30 - i) * 60_000;
    tape.apply({ kind: "create", name: "ChatGPT", symbol: "CHATGPT", mint, creator: pad(`G${i}x`), ts: at }, at);
    tape.apply({ kind: "trade", mint, sol: 1, tokens: 1e7, isBuy: true, user: pad(`G${i}x`), ts: at, curveSol: 1 }, at);
    tape.apply({ kind: "trade", mint, sol: 1, tokens: 1e7, isBuy: false, user: pad(`G${i}x`), ts: at + 30_000, curveSol: 0.1 }, at);
    reg.add(mint, socialsOf({ twitter: "https://x.com/ChatGPTapp" }));
  }
  assert.ok(!reg.reused().some((r) => r.social.label === "@ChatGPTapp"));
  assert.deepEqual(reg.forMint(pad("Gpt2x")), []);
  // Refused by every gateway: the reader is told to back off.
  const shut = new SocialsRegistry(tape, (async () => new Response("no", { status: 403 })) as unknown as typeof fetch);
  assert.equal(await shut.read(fresh, `https://ipfs.io/ipfs/Qm${"b".repeat(44)}`), false);
  const gone = new SocialsRegistry(tape, (async () => new Response("no", { status: 404 })) as unknown as typeof fetch);
  assert.equal(await gone.read(fresh, `https://ipfs.io/ipfs/Qm${"c".repeat(44)}`), true, "missing metadata is not a refusal");
});

test("bundles anywhere in a token's life: four or more wallets in one block are marked, and what they hold is followed", async () => {
  const { PumpTape } = await import("../src/chain/pump.ts");
  const { checkToken } = await import("../src/chain/check.ts");
  const now = 1_792_300_000_000;
  const born = now - 60 * 60_000;
  const mint = "Bund1e1111111111111111111111111111111111111";
  const creator = "Dev11111111111111111111111111111";
  const tape = new PumpTape();
  tape.apply({ kind: "create", name: "B", symbol: "B", mint, creator, ts: born }, born, undefined, 100);
  const w = (p: string, i: number) => `${p}${String(i).padStart(2, "0")}${"1".repeat(30 - p.length)}`;
  const buy = (user: string, tokens: number, slot: number, at = born + 20 * 60_000) => tape.apply({ kind: "trade", mint, sol: 0.3, tokens, isBuy: true, user, ts: at, curveSol: 20 }, at, undefined, slot);
  const sell = (user: string, tokens: number, slot: number, at = born + 40 * 60_000) => tape.apply({ kind: "trade", mint, sol: 0.3, tokens, isBuy: false, user, ts: at, curveSol: 20 }, at, undefined, slot);
  // Organic buyers, one per block: nobody is marked.
  for (let i = 0; i < 20; i++) buy(w("Org", i), 1_000_000, 200 + i * 3);
  // Four wallets moving dust in one block are bots in a busy pool, not a bundle.
  for (let i = 0; i < 4; i++) buy(w("Dst", i), 100_000, 250);
  // Three in one block is not a bundle; the creator never counts.
  for (let i = 0; i < 3; i++) buy(w("Tri", i), 1_000_000, 300);
  buy(creator, 5_000_000, 300);
  // Twenty minutes in, three blocks of four wallets each take 40 million tokens apiece: 480 million, 48% of the supply.
  for (let b = 0; b < 3; b++) for (let i = 0; i < 4; i++) buy(w(`Bx${b}`, i), 40_000_000, 400 + b);
  buy(w("Org", 99), 1_000_000, 410); // closes the last block
  let f = tape.facts(mint, now)!;
  assert.equal(f.bundlers, 12);
  assert.equal(f.bundlersPeak, 0.48);
  assert.equal(f.bundlersHeld, 0.48);
  // Half of them sell out: what they hold falls, the peak stays.
  for (let b = 0; b < 3; b++) for (let i = 0; i < 2; i++) sell(w(`Bx${b}`, i), 40_000_000, 500 + b * 2 + i);
  f = tape.facts(mint, now)!;
  assert.equal(f.bundlersHeld, 0.24);
  assert.equal(f.bundlersPeak, 0.48);
  // The check says so: held up to 48%, 24% now, a caution and not an avoid.
  const c = checkToken(mint, tape.token(mint), { stream: { live: true, lastEventSecAgo: 0 } });
  assert.ok(c.reasons.some((r) => r.startsWith("12 wallets bought it in bundles") && r.includes("48%") && r.includes("24%")));
  assert.equal(c.facts?.bundlers, 12);
  // The rest sell down to 4%: the bundle is history now, a note and no longer a reason.
  for (let b = 0; b < 3; b++) sell(w(`Bx${b}`, 2), 40_000_000, 600 + b);
  for (let b = 0; b < 2; b++) sell(w(`Bx${b}`, 3), 40_000_000, 610 + b);
  f = tape.facts(mint, now)!;
  assert.equal(f.bundlersHeld, 0.04);
  const gone = checkToken(mint, tape.token(mint), { stream: { live: true, lastEventSecAgo: 0 } });
  assert.ok(!gone.reasons.some((r) => r.includes("bought it in bundles")));
  assert.ok(gone.notes.some((n) => /12 wallets bought it in bundles and held up to 48%.*sold down to 4%/.test(n)));
  // It survives a restart.
  const again = new PumpTape();
  again.load(tape.snapshot(), now);
  assert.equal(again.facts(mint, now)!.bundlersPeak, 0.48);
});

test("a token older than the stream gets no pass: holders and the dev's kept record can make it caution or avoid, else unknown", async () => {
  const { outsideCheck } = await import("../src/chain/check.ts");
  const at = Date.UTC(2026, 9, 13, 17, 27);
  const holders = (topShare: number, top10Share = topShare) => ({ top10Share, topShare, programShare: 0.1, creator: null, creatorShare: 0 });
  const whale = outsideCheck("M", { symbol: "SUI", createdAt: at, holders: holders(0.346, 0.593), dev: null });
  assert.equal(whale.verdict, "caution");
  assert.deepEqual(whale.reasons, ["one wallet holds 35% of the supply"]);
  assert.equal(whale.holders?.topWalletPct, 34.6);
  assert.match(whale.notes[0]!, /launched 2026-10-13, before the stream's window/);
  const dumper = outsideCheck("M", { symbol: "X", createdAt: at, holders: holders(0.05, 0.2), dev: { launches: 12, dumped: 11 } });
  assert.equal(dumper.verdict, "avoid");
  assert.equal(dumper.proceed, false);
  const quiet = outsideCheck("M", { symbol: "Y", createdAt: at, holders: holders(0.04, 0.24), dev: { launches: 1, dumped: 0 } });
  assert.equal(quiet.verdict, "unknown");
  assert.deepEqual(quiet.reasons, []);
  const unread = outsideCheck("M", { symbol: "Z", createdAt: at, holders: null, dev: null });
  assert.equal(unread.verdict, "unknown");
  assert.ok(unread.notes.includes("holders could not be read from Solana right now"));
});

test("funderStats counts where traced creators got their first SOL, from the index alone, no RPC", async () => {
  const { Lineage } = await import("../src/chain/lineage.ts");
  const { PumpTape } = await import("../src/chain/pump.ts");
  const { exchangeOf } = await import("../src/chain/exchanges.ts");
  // A labelled Binance hot wallet that ships in exchanges.json.
  const exWallet = "5tzFkiKscXHK5ZXCGbXZxdw7gTjjD1mBwuoFbhUvuAi9";
  assert.ok(exchangeOf(exWallet), "the exchange wallet should resolve to a name");
  const w = (n: string) => `${n}${"1".repeat(44 - n.length)}`;
  const line = new Lineage(new PumpTape(), (async () => ({ json: async () => ({ result: null }) })) as unknown as typeof fetch);
  // Seed the index: two devs from one exchange wallet, one from a private wallet, one with no funder found.
  (line as unknown as { remember(c: string, f: string | null, at: number): void }).remember(w("devA"), exWallet, Date.now());
  (line as unknown as { remember(c: string, f: string | null, at: number): void }).remember(w("devB"), exWallet, Date.now());
  (line as unknown as { remember(c: string, f: string | null, at: number): void }).remember(w("devC"), w("privateFunder"), Date.now());
  (line as unknown as { remember(c: string, f: string | null, at: number): void }).remember(w("devD"), null, Date.now());
  const st = line.funderStats();
  assert.equal(st.traced, 4);
  assert.equal(st.withFunder, 3);
  assert.equal(st.fromExchange, 2);
  assert.equal(st.fromPrivate, 1);
  assert.equal(st.exchanges[0]?.name, "Binance");
  assert.equal(st.exchanges[0]?.devs, 2);
});

test("the trail names where a dev's SOL ended up, three hops deep, and stays quiet on small change", async () => {
  const { trailOf } = await import("../src/chain/outflows.ts");
  const { trailMessage } = await import("../src/telegram.ts");
  const flows = [
    { to: "A", sol: 16.9, from: ["dev"], firstAt: 0, kind: "wallet" as const, label: null, then: { to: "B", sol: 10, kind: "dev" as const, label: null, launches: 2, dumped: 2 } },
    { to: "C", sol: 8.8, from: ["dev"], firstAt: 0, kind: "wallet" as const, label: null, then: { to: "D", sol: 9, kind: "wallet" as const, label: null, then: { to: "E", sol: 9, kind: "kol" as const, label: "Kev", cabal: 7 } } },
    { to: "F", sol: 3, from: ["dev"], firstAt: 0, kind: "exchange" as const, label: "Binance" },
  ];
  const own = new Set(["dev"]);
  const t = trailOf(flows, 28.7, own)!;
  assert.equal(t.devs, 1);
  assert.equal(t.launches, 2);
  assert.deepEqual(t.kols, ["Kev"], "a KOL three hops away is on the trail");
  assert.deepEqual(t.cabals, [7]);
  assert.equal(trailOf(flows.map((f) => ({ ...f, sol: 1 })), 3, own), null, "under five SOL of the dev's out, no summary");
  assert.equal(trailOf([flows[2]!], 30, own), null, "an exchange alone leads nowhere the zoo knows");
  // A sniper sending its own SOL round a loop is not the launch's money.
  assert.equal(trailOf(flows.map((f) => ({ ...f, from: ["sniper"] })), 28.7, own), null);
  const msg = trailMessage("SILK", t);
  assert.match(msg, /Kev, a KOL on Kolscan/);
  assert.match(msg, /not who owns the wallets/);
});

test("a check read from the kept record says where the record stops", async () => {
  const { recordNote } = await import("../src/routes/check.ts");
  const launch = Date.UTC(2026, 9, 29, 10);
  assert.match(recordNote(launch + 3 * 3_600_000, launch), /our record of 29 Oct, 3 h after launch/);
  assert.match(recordNote(launch + 96 * 3_600_000, launch), /our record of 2 Nov, 4 days after launch/);
});

test("the mint says who can still touch holders' tokens", async () => {
  const { rightsOf } = await import("../src/chain/holders.ts");
  const mint = (info: Record<string, unknown>, owner = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA") => ({ owner, data: { parsed: { type: "mint", info } } });
  assert.deepEqual(rightsOf(mint({ mintAuthority: null, freezeAuthority: null })), { program: "token", mintAuthority: null, freezeAuthority: null });
  const hard = rightsOf(mint({
    mintAuthority: "M", freezeAuthority: "F",
    extensions: [
      { extension: "metadataPointer", state: {} },
      { extension: "permanentDelegate", state: { delegate: "D" } },
      { extension: "transferHook", state: { authority: "A", programId: "H" } },
      { extension: "transferFeeConfig", state: { newerTransferFee: { transferFeeBasisPoints: 250 } } },
      { extension: "defaultAccountState", state: { accountState: "frozen" } },
      { extension: "nonTransferable" },
      { extension: "pausableConfig", state: { authority: "P", paused: false } },
    ],
  }, "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"));
  assert.deepEqual(hard, { program: "token-2022", mintAuthority: "M", freezeAuthority: "F", permanentDelegate: "D", transferHook: "H", transferFeeBps: 250, defaultFrozen: true, nonTransferable: true, pauseAuthority: "P" });
  // An unset hook or a zero fee is not a right anyone holds.
  const quiet = rightsOf(mint({ mintAuthority: null, freezeAuthority: null, extensions: [{ extension: "transferHook", state: { programId: null } }, { extension: "transferFeeConfig", state: { newerTransferFee: { transferFeeBasisPoints: 0 } } }] }));
  assert.equal(quiet!.transferHook, undefined);
  assert.equal(quiet!.transferFeeBps, undefined);
  assert.equal(rightsOf(null), null);
  assert.equal(rightsOf({ data: { parsed: { type: "account", info: {} } } }), null);
});

test("a right still held on the mint is a reason; a stablecoin issuer's is only said", async () => {
  const { rightsWarnings, outsideCheck } = await import("../src/chain/check.ts");
  const open = { program: "token" as const, mintAuthority: null, freezeAuthority: null };
  assert.deepEqual(rightsWarnings("X", open), []);
  assert.deepEqual(rightsWarnings("X", null), []);
  const freeze = rightsWarnings("X", { ...open, freezeAuthority: "F" });
  assert.equal(freeze.length, 1);
  assert.equal(freeze[0]!.avoid, true);
  const mint = rightsWarnings("X", { ...open, mintAuthority: "M", transferFeeBps: 250, transferHook: "H" });
  assert.deepEqual(mint.map((w) => w.avoid), [false, false, false]);
  assert.match(mint[2]!.text, /2\.5% fee/);
  // A fee under 1% is a cost of trading, not a reason.
  assert.deepEqual(rightsWarnings("X", { ...open, transferFeeBps: 50 }), []);
  const usdc = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
  assert.deepEqual(rightsWarnings(usdc, { ...open, mintAuthority: "M", freezeAuthority: "F" }), []);
  const out = outsideCheck(usdc, { symbol: "USDC", createdAt: 0, holders: null, rights: { ...open, mintAuthority: "M", freezeAuthority: "F" }, dev: null }, { now: 1 });
  assert.equal(out.verdict, "unknown");
  assert.ok(out.notes.some((n) => n.startsWith("Circle issues it")));
  assert.equal(out.rights?.freezeAuthority, "F");
  const coin = outsideCheck("Y", { symbol: "Y", createdAt: 0, holders: null, rights: { ...open, freezeAuthority: "F" }, dev: null }, { now: 1 });
  assert.equal(coin.verdict, "avoid");
  assert.ok(coin.score! >= 60);
});

test("one hand in many wallets: buyers whose money comes from one wallet, up to four hops back, are one owner", async () => {
  const { traceHand, handWarning } = await import("../src/chain/hand.ts");
  const BINANCE = "5tzFkiKscXHK5ZXCGbXZxdw7gTjjD1mBwuoFbhUvuAi9";
  const buyers = Array.from({ length: 12 }, (_, i) => ({ wallet: `H${i}`, took: 0.033, held: 0.03 }));
  const run = (pays: Record<string, string>) => traceHand(buyers, "DEV", async (w) => pays[w] ?? null);
  // A tree: root -> 2 -> 4 -> 6 -> the twelve buyers. No two buyers share a direct funder past pairs.
  const tree: Record<string, string> = {};
  buyers.forEach((b, i) => Object.assign(tree, { [b.wallet]: `L3${i % 6}`, [`L3${i % 6}`]: `L2${i % 4}`, [`L2${i % 4}`]: `L1${i % 2}`, [`L1${i % 2}`]: "ROOT" }));
  const t = await run(tree);
  assert.equal(t.group!.wallets.length, 12);
  assert.equal(t.group!.root, "ROOT");
  assert.equal(handWarning(t)!.avoid, true);
  // Paid from an exchange: its customers are strangers, the chain stops there.
  const ex = await run(Object.fromEntries(buyers.map((b) => [b.wallet, BINANCE])));
  assert.equal(ex.group, null);
  // The dev's own wallet two hops back.
  const dev = await run(Object.fromEntries(buyers.flatMap((b, i) => [[b.wallet, `M${i % 3}`], [`M${i % 3}`, "DEV"]])));
  assert.equal(dev.group!.dev, true);
  assert.match(handWarning(dev)!.text, /paid from the dev's own wallet/);
  // Three wallets from one funder is under the line; four that took under 20% too.
  const three = await run({ H0: "F", H1: "F", H2: "F" });
  assert.equal(handWarning(three), null);
  const small = await traceHand(buyers.map((b) => ({ ...b, took: 0.04 })).slice(0, 4), null, async () => "F");
  assert.equal(handWarning(small), null);
  // Sold out: still said, as a caution.
  const sold = await traceHand(buyers.map((b) => ({ ...b, held: 0 })), null, async () => "F");
  assert.equal(handWarning(sold)!.avoid, false);
});

test("a funder sent through a program still counts, and a failed read is not taken for no funder", async () => {
  const { fundingIn } = await import("../src/chain/funders.ts");
  const W = "WALLET";
  const plain = { transaction: { message: { instructions: [{ program: "system", parsed: { type: "transfer", info: { source: "BOSS", destination: W, lamports: 50_000_000 } } }] } } };
  assert.equal(fundingIn(plain, W), "BOSS");
  // A multisend program: no system transfer to the wallet at the top level, its balance rises, the signer pays.
  const routed = {
    transaction: { message: { accountKeys: [{ pubkey: "BOSS", signer: true }, { pubkey: "PROGRAM", signer: false }, { pubkey: W, signer: false }], instructions: [{ program: "unknown" }] } },
    meta: { preBalances: [5_000_000_000, 1, 0], postBalances: [4_799_995_000, 1, 200_000_000] },
  };
  assert.equal(fundingIn(routed, W), "BOSS");
  // The wallet signed it: a swap or a sell of its own, not funding.
  const own = { ...routed, transaction: { message: { ...routed.transaction.message, accountKeys: [{ pubkey: "BOSS", signer: true }, { pubkey: "PROGRAM", signer: false }, { pubkey: W, signer: true }] } } };
  assert.equal(fundingIn(own, W), null);
  // Dust is not funding; a failed transaction moved nothing.
  assert.equal(fundingIn({ ...routed, meta: { preBalances: [5, 1, 0], postBalances: [4, 1, 1_000] } }, W), null);
  assert.equal(fundingIn({ ...plain, meta: { err: { InstructionError: [0, "x"] } } }, W), null);

  const { traceHand } = await import("../src/chain/hand.ts");
  const buyers = Array.from({ length: 6 }, (_, i) => ({ wallet: `B${i}`, took: 0.05, held: 0.05 }));
  const r = await traceHand(buyers, null, async (w) => (w === "B0" ? { funder: null, why: "rpc" } : w === "B1" ? { funder: null, why: "long" } : w.startsWith("B") ? "F" : null));
  assert.equal(r.traced, 4);
  assert.deepEqual(r.missed, { none: 0, rpc: 1, long: 1, upstream: 0 });
  assert.equal(r.group!.wallets.length, 4);
});

test("the one-wallet check says whether it ran complete, missed reads, or ran out of time", async () => {
  const { traceHand, handNote, handWithin, handWarning } = await import("../src/chain/hand.ts");
  const { checkToken } = await import("../src/chain/check.ts");
  const buyers = Array.from({ length: 12 }, (_, i) => ({ wallet: `C${i}`, took: 0.03, held: 0.03 }));
  // All twelve read, every one from its own funder: complete, and nothing to flag.
  const clean = await traceHand(buyers, null, async (w) => (w.startsWith("C") ? `F${w}` : null));
  assert.equal(clean.traced, 12);
  assert.match(handNote(clean)!, /^the money of its 12 biggest buyers was traced up to 4 hops back: no one wallet paid enough of them to flag$/);
  // One read refused: the same clean result is not a clean bill.
  const gap = await traceHand(buyers, null, async (w) => (w === "C3" ? { funder: null, why: "rpc" } : w.startsWith("C") ? `F${w}` : null));
  assert.equal(handNote(gap), "the funding of 1 of its 12 biggest buyers could not be read this time, so the one-wallet check is incomplete: check again in a minute");
  const deep = await traceHand(buyers, null, async (w) => (w === "C3" ? { funder: null, why: "long" } : w.startsWith("C") ? `F${w}` : null));
  assert.match(handNote(deep)!, /^the funding of 1 of its 12 biggest buyers is too far back/);
  // A read that fails further up, on a buyer's funder's funder, leaves the check incomplete too: the shared wallet could sit above it.
  const above = await traceHand(buyers, null, async (w) => (w === "FC3" ? { funder: null, why: "rpc" } : w === "FC5" ? { funder: null, why: "long" } : w.startsWith("C") ? `F${w}` : null));
  assert.equal(above.traced, 12);
  // FC3's read failed: a gap. FC5's history is too deep: a busy wallet, the end of that trail.
  assert.equal(above.missed!.upstream, 1);
  assert.equal(handNote(above), "the funding of 1 of its 12 biggest buyers could not be read this time, so the one-wallet check is incomplete: check again in a minute");
  const aboveLong = await traceHand(buyers, null, async (w) => (w === "FC5" ? { funder: null, why: "long" } : w.startsWith("C") ? `F${w}` : null));
  assert.equal(aboveLong.missed!.upstream, 0);
  assert.match(handNote(aboveLong)!, /^the money of its 12 biggest buyers was traced/);
  // The end of a trail is not a gap.
  assert.equal(clean.missed!.upstream, 0);
  const bare = await traceHand(buyers, null, async (w) => (w === "C3" ? null : w.startsWith("C") ? `F${w}` : null));
  assert.match(handNote(bare)!, /no one wallet paid enough of them to flag \(1 had no funding to follow\)$/);
  // A flagged hand is a reason, not a note.
  const one = await traceHand(buyers, null, async () => "F");
  assert.ok(handWarning(one));
  assert.equal(handNote(one), null);
  // Out of time: said as late, not as no hand.
  assert.match(handNote({ checked: 12, traced: 0, late: true, group: null })!, /took too long to read this time/);
  // With no funding reads on this node there is nothing to wait for: no answer, not a late one.
  assert.equal(await handWithin("SLOWMINT", buyers, null, 1), null);
  // The note reaches the check, unscored.
  const facts = { ageMin: 45, buys: 80, sells: 30, buyers: 60, solIn: 20, solOut: 5, curveSol: 15, creatorSold: 0, creatorLaunches24h: 1, graduated: false, top5Share: 0.3, repeatBuyers: 8, trades15m: 50, bundleWallets: 0, bundleShare: 0, poolSol: null, ammBuys: 0, ammSells: 0, ammSolIn: 0, ammSolOut: 0 } as never;
  const rec = { wallet: "w", launches24h: 1, launches48h: 1, dumped: 0, medianDumpMin: null, graduated: 0, recent: [] } as never;
  const a = checkToken("M", { symbol: "OK", facts, creatorRecord: rec }, { hand: clean });
  const b = checkToken("M", { symbol: "OK", facts, creatorRecord: rec }, { hand: gap });
  assert.equal(a.verdict, b.verdict);
  assert.equal(a.score, b.score);
  assert.ok(b.notes.some((n) => n.includes("one-wallet check is incomplete")));
});

test("the hand trace reads top-ups before the buy, money sent as USDC, and the next 12 buyers", async () => {
  const { traceHand, handWarning, handNote } = await import("../src/chain/hand.ts");
  const { fundingIn } = await import("../src/chain/funders.ts");
  const BINANCE = "5tzFkiKscXHK5ZXCGbXZxdw7gTjjD1mBwuoFbhUvuAi9";
  const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
  // Paid in USDC: the wallet's token account rose, the sender signed.
  const usdc = {
    transaction: { message: { accountKeys: [{ pubkey: "BOSS", signer: true }, { pubkey: "W", signer: false }], instructions: [{ program: "spl-token" }] } },
    meta: {
      preBalances: [1, 0], postBalances: [1, 0],
      preTokenBalances: [{ accountIndex: 2, mint: USDC, owner: "BOSS", uiTokenAmount: { amount: "50000000" } }],
      postTokenBalances: [{ accountIndex: 2, mint: USDC, owner: "BOSS", uiTokenAmount: { amount: "0" } }, { accountIndex: 3, mint: USDC, owner: "W", uiTokenAmount: { amount: "50000000" } }],
    },
  };
  assert.equal(fundingIn(usdc as never, "W"), "BOSS");
  // Dust in USDC is not funding; the wallet's own swap is not either.
  const dust = { ...usdc, meta: { ...usdc.meta, postTokenBalances: [{ accountIndex: 3, mint: USDC, owner: "W", uiTokenAmount: { amount: "1000" } }] } };
  assert.equal(fundingIn(dust as never, "W"), null);
  const swap = { ...usdc, transaction: { message: { ...usdc.transaction.message, accountKeys: [{ pubkey: "BOSS", signer: true }, { pubkey: "W", signer: true }] } } };
  assert.equal(fundingIn(swap as never, "W"), null);

  // Every buyer first withdrew from an exchange, then one wallet topped them all up right before they bought.
  const buyers = Array.from({ length: 8 }, (_, i) => ({ wallet: `T${i}`, took: 0.05, held: 0.05, at: 1_000_000 }));
  const exFirst = async (w: string) => (w.startsWith("T") ? BINANCE : null);
  const plain = await traceHand(buyers, null, exFirst);
  assert.equal(plain.group, null);
  const topped = await traceHand(buyers, null, exFirst, async () => "HAND");
  assert.equal(topped.group!.wallets.length, 8);
  assert.equal(topped.group!.root, "HAND");
  assert.equal(handWarning(topped)!.avoid, true);
  // Topped up from the exchange too: still strangers.
  assert.equal((await traceHand(buyers, null, exFirst, async () => BINANCE)).group, null);
  // A failed top-up read leaves the check incomplete.
  const failed = await traceHand(buyers, null, exFirst, async (w) => (w === "T2" ? { funder: null, why: "rpc" } : null));
  assert.equal(failed.missed!.upstream, 1);
  assert.match(handNote(failed)!, /could not be read this time/);

  // A hand spread thin: 12 real buyers on top, the hand's 6 wallets in places 13 to 24, paid from one wallet two hops back.
  const crowd = [
    ...Array.from({ length: 12 }, (_, i) => ({ wallet: `R${i}`, took: 0.04, held: 0.04 })),
    ...Array.from({ length: 12 }, (_, i) => ({ wallet: `S${i}`, took: 0.035, held: 0.035 })),
  ];
  const pays = (w: string) => (w.startsWith("R") ? `own${w}` : /^S[0-5]$/.test(w) ? `mid${Number(w.slice(1)) % 3}` : w.startsWith("mid") ? "BOSS" : w.startsWith("S") ? `own${w}` : null);
  const thin = await traceHand(crowd, null, async (w) => pays(w));
  assert.equal(thin.checked, 24);
  assert.equal(thin.group!.wallets.length, 6);
  assert.equal(thin.group!.root, "BOSS");
  assert.ok(handWarning(thin));
});

test("the top-up read reuses a short history and the transactions the funder read already fetched", async () => {
  const { readFunder, readTopUp } = await import("../src/chain/funders.ts");
  const W = "TOPPEDWALLET";
  const calls: string[] = [];
  const tx = (from: string, to: string) => ({ transaction: { message: { instructions: [{ program: "system", parsed: { type: "transfer", info: { source: from, destination: to, lamports: 50_000_000 } } }] } } });
  const book: Record<string, unknown> = { s1: tx("EXCH", W), s2: tx("HAND", W), s3: { transaction: { message: { instructions: [] } } } };
  const fake = (async (_u: string, init: { body: string }) => {
    const { method, params } = JSON.parse(init.body);
    calls.push(method);
    const result =
      method === "getTransactionsForAddress" ? { data: [{ signature: "s1", blockTime: 100 }, { signature: "s2", blockTime: 200 }, { signature: "s3", blockTime: 201 }] }
      : method === "getTransaction" ? book[params[0]]
      : null;
    return new Response(JSON.stringify({ result }));
  }) as unknown as typeof fetch;
  assert.equal((await readFunder(W, fake)).funder, "EXCH");
  const before = calls.length;
  // Bought at 201: the transfer right before is the top-up.
  assert.equal((await readTopUp(W, 201_000, fake)).funder, "HAND");
  assert.ok(!calls.slice(before).includes("getSignaturesForAddress"));
  assert.ok(calls.slice(before).filter((m) => m === "getTransaction").length <= 1);
});

test("an established coin: weeks old, graduated, a live pool - bundles and churn over its life are notes; bundlers still holding 40% are not", async () => {
  const { checkToken } = await import("../src/chain/check.ts");
  const base = { buys: 80, sells: 30, buyers: 60, solIn: 20, solOut: 5, curveSol: 85, creatorSold: 0, creatorLaunches24h: 1, top5Share: 0.3, repeatBuyers: 8, trades15m: 50, bundleWallets: 0, bundleShare: 0, ammSolIn: 0, ammSolOut: 0 };
  const rec = { wallet: "w", launches24h: 1, launches48h: 1, dumped: 0, medianDumpMin: null, graduated: 1, recent: [] } as never;
  const old = (x: Record<string, unknown>) => checkToken("M", { symbol: "OLD", facts: { ...base, ageMin: 39 * 1_440, graduated: true, poolSol: 112, buyers: 618, buys: 5000, sells: 4000, ammBuys: 9000, ammSells: 8000, bundlers: 298, bundlersPeak: 0.44, bundlersHeld: 0.14, washShare: 0.36, ...x } as never, creatorRecord: rec });
  const c = old({});
  assert.ok(!c.reasons.some((r: string) => /bundles|selling back/.test(r)), c.reasons.join(" | "));
  assert.ok(c.notes.some((n: string) => /298 wallets have bought it in bundles over its 39 days/.test(n)));
  assert.ok(c.notes.some((n: string) => /36% of its trading over its life/.test(n)));
  // Bundlers still holding 40%+ are a reason at any age (with a crowd in, the crowd rule makes it caution).
  assert.ok(old({ bundlersHeld: 0.45 }).reasons.some((r: string) => /bundles/.test(r)));
  // Two days old, or a pool under what it opened with: the launch rules still apply.
  assert.ok(old({ ageMin: 2 * 1_440 }).reasons.some((r: string) => /bundles/.test(r)));
  assert.ok(old({ poolSol: 40 }).reasons.some((r: string) => /selling back/.test(r)));
});

test("a Raydium coin launched before the stream watched is read from the chain on demand, then followed quietly", async () => {
  const { readFileSync } = await import("node:fs");
  const { Adopter, findPool } = await import("../src/chain/adopt.ts");
  const { checkToken: ck } = await import("../src/chain/check.ts");
  const { RAYDIUM_AMM_PROGRAM } = await import("../src/chain/launchpads.ts");
  const { metadataAddress } = await import("../src/chain/poolMeta.ts");
  const { PumpTape } = await import("../src/chain/pump.ts");
  const fixtures = JSON.parse(readFileSync(new URL("./fixtures/raydium.json", import.meta.url), "utf8")) as Array<{ what: string; tx: any }>;
  const byWhat = (w: string) => fixtures.find((f) => f.what === w)!.tx;
  const mint = "CcpN5RXTEjbRqbtuHoxyiMZorzsghbfpeyYQjSvTgS27";
  const pool = "4P4WjRDEihtBCa4M1Fnrvf1f9JuLspqzo1smCR1Mnr7v";
  const sigOf: Record<string, string> = { "amm:create": "S-create", "amm:buy": "S-buy", "amm:arb": "S-arb", "amm:sell": "S-sell" };
  const txBySig = new Map(Object.entries(sigOf).map(([w, s]) => [s, byWhat(w)]));
  const str = (x: string, pad: number) => {
    const b = Buffer.alloc(4 + pad);
    b.writeUInt32LE(pad);
    b.write(x, 4);
    return b;
  };
  const metaAccount = Buffer.concat([Buffer.from([4]), Buffer.alloc(64), str("Santa", 32), str("SANTA", 10)]).toString("base64");
  const calls: string[] = [];
  const rpc = async <T,>(method: string, params: unknown[]): Promise<T | null> => {
    const a = params[0] as string;
    calls.push(`${method}:${a}`);
    if (method === "getAccountInfo" && a === pool) return { value: { owner: RAYDIUM_AMM_PROGRAM } } as T;
    if (method === "getAccountInfo" && a === mint) return { value: { data: { parsed: { info: { supply: "1000000000000000", decimals: 6 } } } } } as T;
    if (method === "getAccountInfo" && a === metadataAddress(mint)) return { value: { data: [metaAccount, "base64"] } } as T;
    if (method === "getSignaturesForAddress" && a === pool)
      return [
        { signature: "S-sell", blockTime: byWhat("amm:sell").blockTime },
        { signature: "S-bad", blockTime: byWhat("amm:sell").blockTime, err: { x: 1 } },
        { signature: "S-buy", blockTime: byWhat("amm:buy").blockTime },
        { signature: "S-arb", blockTime: byWhat("amm:arb").blockTime },
        { signature: "S-create", blockTime: byWhat("amm:create").blockTime },
      ] as T;
    // The mint is older than its pool by a day.
    if (method === "getSignaturesForAddress" && a === mint) return [{ signature: "M-first", blockTime: byWhat("amm:create").blockTime - 86_400 }] as T;
    if (method === "getTransaction") return (txBySig.get(a) ?? null) as T;
    return null;
  };
  const dex = (async (u: string) => {
    calls.push(`dex:${u}`);
    return new Response(JSON.stringify([
      { chainId: "solana", dexId: "pumpswap", pairAddress: "X".padEnd(44, "x"), quoteToken: { address: "So11111111111111111111111111111111111111112" }, liquidity: { usd: 9e9 } },
      { chainId: "solana", dexId: "raydium", pairAddress: pool, pairCreatedAt: 1, baseToken: { address: mint }, quoteToken: { address: "So11111111111111111111111111111111111111112" }, liquidity: { usd: 50_000 } },
    ]));
  }) as typeof fetch;

  const where = await findPool(mint, rpc, dex);
  assert.deepEqual({ ...where, dex: undefined }, { kind: "raydium", pool, venue: "raydium", listedAt: 1, dex: undefined });
  assert.equal(where!.dex!.liquidityUsd, 50_000);

  const tape = new PumpTape();
  tape.connected = true;
  const heard = Date.now() - 1_000;
  tape.lastEventAt = heard;
  const followed: string[] = [];
  tape.followRaydium = (p) => void followed.push(p);
  const adopter = new Adopter(tape, { rpc, fetchFn: dex, gapMs: 0, backoffMs: 0 });
  const first = adopter.request(mint);
  assert.equal(first.state, "reading");
  // A second ask while it reads starts nothing new.
  assert.equal(adopter.request(mint).state, "reading");
  const done = await adopter.ensure(mint, 5_000);
  assert.equal(done.state, "tracked");
  assert.deepEqual(followed, [pool]);
  // The card is up before its opening is found: no dev yet, said so.
  assert.equal(tape.token(mint)!.creator, "");
  assert.equal(tape.token(mint)!.facts.creatorPending, true);
  assert.ok(ck(mint, tape.token(mint)!).notes.some((n) => n.startsWith("dev is still being looked up")));
  await adopter.idle();
  assert.equal(tape.token(mint)!.facts.creatorPending, undefined);

  const t = tape.token(mint)!;
  assert.equal(t.symbol, "SANTA");
  assert.equal(t.creator, "HTzhUPE8jXxLgugWkK8RACVihaRjizmSHcQkG3yTHaXP");
  assert.equal(t.createdAt, byWhat("amm:create").blockTime * 1000);
  const birth = tape.birthOf(mint)!;
  assert.equal(birth.adopted, true);
  assert.equal(birth.mintCreatedAt, (byWhat("amm:create").blockTime - 86_400) * 1000);
  assert.equal(birth.poolOpenedAt, byWhat("amm:create").blockTime * 1000);
  // Three swaps read back: two buyers and a seller; the failed one skipped.
  assert.equal(t.facts.buys, 2);
  assert.equal(t.facts.sells, 1);
  assert.equal(t.facts.venue, "raydium");
  // The backfill is not news: no whale moment, the stream's heartbeat and counters untouched.
  assert.equal(tape.lastEventAt, heard);
  assert.equal(tape.status().seen.trades, 0);
  assert.ok(!(tape as any).pulse.some((e: any) => e.mint === mint));
  // Not in the launches, the feed's recent list, the timed readings or the odds.
  assert.equal(tape.launches(10).length, 0);
  assert.equal(tape.dueMarks(Date.now() + 6 * 60_000).length, 0);
  assert.equal(tape.oddsInputs(mint, { social: false, funderExchange: false, funderMany: false }), null);
  // Kept two days from when it was adopted, not from its old pool's opening.
  tape.prune(Date.now() + 3_600_000);
  assert.ok(tape.has(mint));
  tape.prune(Date.now() + 49 * 3_600_000);
  assert.ok(!tape.has(mint));

  // A live trade after adoption counts like any other.
  const tape2 = new PumpTape();
  const a2 = new Adopter(tape2, { rpc, fetchFn: dex, gapMs: 0, backoffMs: 0, backfill: 0 });
  assert.equal((await a2.ensure(mint, 5_000)).state, "tracked");
  tape2.apply({ kind: "trade", venue: "raydium", mint, user: "B".padEnd(44, "b"), isBuy: true, sol: 1, tokens: 1_000, ts: Date.now(), curveSol: null }, Date.now());
  assert.equal(tape2.token(mint)!.facts.buys, 1);
});

test("adoption: a coin with no Raydium pool is a miss kept ten minutes, and a full queue says come back", async () => {
  const { Adopter } = await import("../src/chain/adopt.ts");
  const { PumpTape } = await import("../src/chain/pump.ts");
  let asked = 0;
  const rpc = async <T,>(): Promise<T | null> => {
    asked += 1;
    return null;
  };
  const dex = (async () => new Response("[]")) as typeof fetch;
  const tape = new PumpTape();
  const a = new Adopter(tape, { rpc, fetchFn: dex, gapMs: 0, backoffMs: 0, maxQueue: 1 });
  const mint = "A".padEnd(44, "a");
  assert.equal((await a.ensure(mint, 5_000)).state, "missed");
  const before = asked;
  assert.equal(a.request(mint).state, "missed");
  assert.equal(asked, before);
  assert.equal(a.request(mint, Date.now() + 11 * 60_000).state, "reading");

  // One being read, one waiting, the next is turned away.
  const slow = new Adopter(new PumpTape(), { rpc: async () => new Promise((r) => setTimeout(() => r(null), 50)), fetchFn: dex, gapMs: 0, maxQueue: 1 });
  assert.equal(slow.request("B".padEnd(44, "b")).state, "reading");
  assert.equal(slow.request("C".padEnd(44, "c")).state, "reading");
  assert.equal(slow.request("D".padEnd(44, "d")).state, "busy");
});

test("a Raydium launch's '?' symbol is replaced in the moments once its name arrives, and an older mint keeps both times", async () => {
  const { PumpTape } = await import("../src/chain/pump.ts");
  const tape = new PumpTape();
  const now = Date.now();
  const mint = "CcpN5RXTEjbRqbtuHoxyiMZorzsghbfpeyYQjSvTgS27";
  tape.apply({ kind: "create", venue: "raydium", name: "", symbol: "", mint, creator: "C".padEnd(44, "c"), ts: now - 60_000, pool: "4P4WjRDEihtBCa4M1Fnrvf1f9JuLspqzo1smCR1Mnr7v" }, now);
  assert.equal((tape as any).pulse.find((e: any) => e.mint === mint).symbol, "?");
  let told = "";
  tape.onMetaFilled = (_m, s) => void (told = s);
  tape.fillMeta(mint, { symbol: "SANTA", name: "Santa", mintCreatedAt: now - 3 * 86_400_000 });
  assert.equal((tape as any).pulse.find((e: any) => e.mint === mint).symbol, "SANTA");
  assert.equal(told, "SANTA");
  assert.deepEqual(tape.birthOf(mint), { poolOpenedAt: now - 60_000, mintCreatedAt: now - 3 * 86_400_000, adopted: false, adoptedAt: null });
  // A mint made in the same minute as its pool is just the launch.
  const tape2 = new PumpTape();
  tape2.apply({ kind: "create", venue: "cpmm", name: "", symbol: "", mint, creator: "C".padEnd(44, "c"), ts: now - 60_000, pool: "GdTEWLhzhmNJnY8wR2MGNBRSZ2oz94qzYNEq3VVKmRED" }, now);
  tape2.fillMeta(mint, { mintCreatedAt: now - 70_000 });
  assert.equal(tape2.birthOf(mint)!.mintCreatedAt, null);
});

test("adoption under 429s: backoff retries, a failed read-back is partial with DexScreener's numbers, never a dead-coin avoid, and tried again", async () => {
  const { readFileSync } = await import("node:fs");
  const { Adopter, patient } = await import("../src/chain/adopt.ts");
  const { RAYDIUM_AMM_PROGRAM } = await import("../src/chain/launchpads.ts");
  const { checkToken, PARTIAL_NOTE } = await import("../src/chain/check.ts");
  const { PumpTape } = await import("../src/chain/pump.ts");
  // Two refusals, then the answer.
  let n = 0;
  assert.equal(await patient(async () => (++n < 3 ? null : 7), 0), 7);
  assert.equal(n, 3);
  assert.equal(await patient(async () => null, 0, 4), null);

  const fixtures = JSON.parse(readFileSync(new URL("./fixtures/raydium.json", import.meta.url), "utf8")) as Array<{ what: string; tx: any }>;
  const mint = "CcpN5RXTEjbRqbtuHoxyiMZorzsghbfpeyYQjSvTgS27";
  const pool = "4P4WjRDEihtBCa4M1Fnrvf1f9JuLspqzo1smCR1Mnr7v";
  let refuse = true;
  const rpc = async <T,>(method: string, params: unknown[]): Promise<T | null> => {
    const a = params[0] as string;
    if (method === "getAccountInfo" && a === pool) return { value: { owner: RAYDIUM_AMM_PROGRAM } } as T;
    if (method === "getAccountInfo") return { value: null } as T;
    // The public RPC refusing every signature page, until it stops.
    if (method === "getSignaturesForAddress" && a === pool) return refuse ? null : ([{ signature: "S-buy", blockTime: fixtures.find((f) => f.what === "amm:buy")!.tx.blockTime }] as T);
    if (method === "getSignaturesForAddress") return [] as T;
    if (method === "getTransaction") return fixtures.find((f) => f.what === "amm:buy")!.tx as T;
    return null;
  };
  const pair = { chainId: "solana", dexId: "raydium", pairAddress: pool, pairCreatedAt: Date.now() - 2 * 86_400_000, priceUsd: "0.0012", marketCap: 1_200_000, baseToken: { address: mint }, quoteToken: { address: "So11111111111111111111111111111111111111112" }, liquidity: { usd: 80_000, base: 3e7, quote: 260 }, txns: { h24: { buys: 900, sells: 700 } } };
  const dex = (async () => new Response(JSON.stringify([pair]))) as typeof fetch;
  const tape = new PumpTape();
  const a = new Adopter(tape, { rpc, fetchFn: dex, gapMs: 0, backoffMs: 0, retryMs: 20, retries: 3 });
  assert.equal((await a.ensure(mint, 5_000)).state, "tracked");
  const t = tape.token(mint)!;
  assert.equal(t.facts.partial, true);
  assert.equal(t.facts.dex!.poolSol, 260);
  assert.equal(t.facts.dex!.buys24h, 900);
  // Two days old, no trades read: not "nobody bought", not "the curve is back where it opened", not an avoid.
  const c = checkToken(mint, t);
  assert.equal(c.verdict, "unknown");
  assert.equal(c.partial, true);
  assert.deepEqual(c.reasons, [PARTIAL_NOTE]);
  assert.ok(![...c.reasons, ...c.notes].some((r) => /curve|nobody/.test(r)), JSON.stringify(c));
  // The background retry reads it once the RPC answers again.
  refuse = false;
  for (let i = 0; i < 100 && tape.token(mint)!.facts.partial; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(tape.token(mint)!.facts.partial, undefined);
  assert.equal(tape.token(mint)!.facts.buys, 1);
});

test("a Raydium launch hours old with no trades is never called a dead curve", async () => {
  const { checkToken } = await import("../src/chain/check.ts");
  const { PumpTape } = await import("../src/chain/pump.ts");
  const tape = new PumpTape();
  const now = Date.now();
  const mint = "CcpN5RXTEjbRqbtuHoxyiMZorzsghbfpeyYQjSvTgS27";
  tape.apply({ kind: "create", venue: "raydium", name: "S", symbol: "S", mint, creator: "C".padEnd(44, "c"), ts: now - 8 * 3_600_000, pool: "4P4WjRDEihtBCa4M1Fnrvf1f9JuLspqzo1smCR1Mnr7v" }, now);
  const c = checkToken(mint, tape.token(mint, now), { now });
  assert.ok(![...c.reasons, ...c.notes].some((r) => /curve/.test(r)), JSON.stringify(c.reasons));
});

test("adoption beyond Raydium: a pump.fun curve, a PumpSwap pool after graduation, and Meteora's curve, each read back and kept out of the trial", async () => {
  const { readFileSync } = await import("node:fs");
  const { Adopter, bondingCurveOf, findPool } = await import("../src/chain/adopt.ts");
  const { DBC_PROGRAM } = await import("../src/chain/launchpads.ts");
  const { checkToken } = await import("../src/chain/check.ts");
  const { fromBase58, PUMP_AMM_PROGRAM, PUMP_PROGRAM, PumpTape } = await import("../src/chain/pump.ts");
  const key = (s: string) => fromBase58(s);
  const str = (s: string) => {
    const b = Buffer.from(s);
    const len = Buffer.alloc(4);
    len.writeUInt32LE(b.length);
    return Buffer.concat([len, b]);
  };
  const u64 = (n: bigint) => {
    const b = Buffer.alloc(8);
    b.writeBigUInt64LE(n);
    return b;
  };
  const line = (disc: number[], body: Buffer) => `Program data: ${Buffer.concat([Buffer.from(disc), body]).toString("base64")}`;
  const MINT = "Gfur7siWmL1SjkBit3mA4rJ1PqBGJzje5ZwQZkqapump";
  const CREATOR = "So11111111111111111111111111111111111111112";
  const BUYER = "11111111111111111111111111111111";
  const now = Date.now();
  const sec = BigInt(Math.floor(now / 1000) - 3 * 86_400);
  const create = line([27, 114, 169, 77, 222, 235, 99, 118], Buffer.concat([str("silk road"), str("SILK"), str("ipfs://x"), key(MINT), key(BUYER), key(CREATOR)]));
  const trade = (user: string, isBuy: boolean, tokens: bigint) =>
    line([189, 219, 127, 211, 78, 230, 97, 238], Buffer.concat([key(MINT), u64(500_000_000n), u64(tokens * 1_000_000n), Buffer.from([isBuy ? 1 : 0]), key(user), u64(sec + 100n), u64(0n), u64(0n), u64(40_000_000_000n)]));
  const tx = (logs: string[], blockTime = Number(sec)) => ({ blockTime, slot: 1, transaction: { message: { accountKeys: [CREATOR], instructions: [] } }, meta: { err: null, logMessages: logs } });
  const realSell =
    "Program data: Pi83CqUD3CovcdBqAAAAABkaUl4BAAAAd8piXdX1AQAZGlJeAQAAADdBQP+s5wMA568N9aIAAABPTx3M/6kGAQwtWRb3LwIAGQAAAAAAAACYJLJgZgEAAAUAAAAAAAAAuG3wrEcAAAB0CKe1kC4CALyatghJLgIARdq8folYGiZgs8xYV4Fu5R5hivgdSvWEpFJwUyXUDOZEgAMe6AHxidtaU/9QdEAQ+3KCTi/4ky8ebR8WSdG5MTdS4IgTCT2TGl4EcxRbqvuSq9lLzJQOs8JCyKq3QlerhTWFkd2+V3gQvzFGNuCfmhW3UqHe2j1T3idKaWgPm95KwvjQ3Vy8l+MonBl8tQYqVPPZVrnOblEV+WVnqlyz5ryFgGo/TURi+0sX74LE2NiJZ56XysFhBl168zXVUH8BAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAIgTAAAAAAAA3DZ41iMAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
  const SWAP_POOL = "5hgao1gkk4742tsPbJaJoXtKViRNVYw6KPEn2Jvm4HaM";
  const curve = bondingCurveOf(MINT);
  const txs: Record<string, unknown> = { "C-create": tx([create]), "C-buy": tx([trade(BUYER, true, 50n)]), "C-sell": tx([trade(BUYER, false, 20n)]), "P-sell": tx([realSell]) };
  const owners: Record<string, string> = { [curve]: PUMP_PROGRAM, [SWAP_POOL]: PUMP_AMM_PROGRAM };
  const sigs: Record<string, unknown[]> = {
    [curve]: [{ signature: "C-sell", blockTime: Number(sec) + 200 }, { signature: "C-buy", blockTime: Number(sec) + 100 }, { signature: "C-create", blockTime: Number(sec) }],
    [SWAP_POOL]: [{ signature: "P-sell", blockTime: Number(sec) + 500 }],
  };
  const rpc = async <T,>(method: string, params: unknown[]): Promise<T | null> => {
    const a = params[0] as string;
    if (method === "getAccountInfo") return { value: owners[a] ? { owner: owners[a] } : null } as T;
    if (method === "getSignaturesForAddress") return (sigs[a] ?? []) as T;
    if (method === "getTransaction") return (txs[a] ?? null) as T;
    return null;
  };
  const dexOf = (pairs: unknown[]) => (async () => new Response(JSON.stringify(pairs))) as typeof fetch;

  // On the curve: found by its curve account even without DexScreener, read from its logs, the launch its opening.
  assert.deepEqual(await findPool(MINT, rpc, dexOf([])), { kind: "curve", pool: curve, listedAt: null });
  const tape = new PumpTape();
  const a = new Adopter(tape, { rpc, fetchFn: dexOf([]), gapMs: 0, backoffMs: 0 });
  assert.equal((await a.ensure(MINT, 5_000)).state, "tracked");
  await a.idle();
  let t = tape.token(MINT)!;
  assert.equal(t.creator, CREATOR);
  assert.equal(t.symbol, "SILK");
  assert.equal(t.facts.buys, 1);
  assert.equal(t.facts.sells, 1);
  assert.equal(t.facts.adopted, true);
  assert.equal(t.facts.venue, undefined);
  // Out of the trial, the odds and the launches, though it is a pump.fun coin.
  assert.equal(tape.dueMarks(now + 6 * 60_000).length, 0);
  assert.equal(tape.oddsInputs(MINT, { social: false, funderExchange: false, funderMany: false }), null);
  assert.equal(tape.launches(10).length, 0);
  // Its live curve trades come in from the stream's pump.fun lane like any other.
  tape.apply({ kind: "trade", mint: MINT, user: "B".padEnd(44, "b"), isBuy: true, sol: 1, tokens: 1e6, ts: now, curveSol: 41 }, now);
  assert.equal(tape.token(MINT)!.facts.buys, 2);

  // Graduated: DexScreener's deepest pair is the PumpSwap pool; the launch is still read from the curve account.
  const tape2 = new PumpTape();
  const pairs = [
    { dexId: "pumpfun", pairAddress: curve, liquidity: { usd: 0 }, quoteToken: { address: CREATOR } },
    { dexId: "pumpswap", pairAddress: SWAP_POOL, liquidity: { usd: 90_000 }, quoteToken: { address: CREATOR } },
  ];
  const a2 = new Adopter(tape2, { rpc, fetchFn: dexOf(pairs), gapMs: 0, backoffMs: 0 });
  assert.equal((await a2.ensure(MINT, 5_000)).state, "tracked");
  await a2.idle();
  t = tape2.token(MINT)!;
  assert.equal(t.creator, CREATOR);
  assert.equal(t.facts.graduated, true);
  assert.equal(t.facts.ammSells, 1);
  assert.deepEqual(tape2.poolAddresses(), [SWAP_POOL]);
  // Buyers in the pool only: not "nobody has bought it".
  t.facts.ammBuys = 3;
  assert.ok(!checkToken(MINT, t).reasons.includes("nobody has bought it"));

  // Meteora's curve, from real mainnet transactions: the launch its opening, the buy read back.
  const fx = JSON.parse(readFileSync(new URL("./fixtures/launchpads.json", import.meta.url), "utf8")) as Array<{ what: string; tx: any }>;
  const DBC_MINT = "3UNs3RobwhxDqRcYAgNV5fKKdCf4sJPCfeh3CSDBRYbt";
  const VPOOL = "V".padEnd(44, "v");
  const at = (what: string, d: number) => ({ ...fx.find((f) => f.what === what)!.tx, blockTime: Number(sec) + d });
  const rpc3 = async <T,>(method: string, params: unknown[]): Promise<T | null> => {
    const x = params[0] as string;
    if (method === "getAccountInfo") return { value: x === VPOOL ? { owner: DBC_PROGRAM } : null } as T;
    if (method === "getSignaturesForAddress") return (x === VPOOL ? [{ signature: "D-buy" }, { signature: "D-create" }] : []) as T;
    if (method === "getTransaction") return (x === "D-buy" ? at("dbc:buy", 60) : x === "D-create" ? at("dbc:create", 0) : null) as T;
    return null;
  };
  const tape3 = new PumpTape();
  const a3 = new Adopter(tape3, { rpc: rpc3, fetchFn: dexOf([{ dexId: "meteora", pairAddress: VPOOL, liquidity: { usd: 5 } }]), gapMs: 0, backoffMs: 0 });
  assert.equal((await a3.ensure(DBC_MINT, 5_000)).state, "tracked");
  await a3.idle();
  const d = tape3.token(DBC_MINT)!;
  assert.equal(d.creator, "GDEUpEgzz3w6uff4pLAHjt94QdaWnn5jWaehU2G7yruo");
  assert.equal(d.symbol, "VAK");
  assert.equal(d.facts.venue, "dbc");
  assert.equal(d.facts.buys, 1);
});

test("adoption puts the card up from the first trades read in parallel, the rest and the opening later, with an ETA from the stage it is in", async () => {
  const { Adopter } = await import("../src/chain/adopt.ts");
  const { RAYDIUM_AMM_PROGRAM } = await import("../src/chain/launchpads.ts");
  const { PumpTape } = await import("../src/chain/pump.ts");
  const { readFileSync } = await import("node:fs");
  const fixtures = JSON.parse(readFileSync(new URL("./fixtures/raydium.json", import.meta.url), "utf8")) as Array<{ what: string; tx: any }>;
  const buy = fixtures.find((f) => f.what === "amm:buy")!.tx;
  const mint = "CcpN5RXTEjbRqbtuHoxyiMZorzsghbfpeyYQjSvTgS27";
  const pool = "4P4WjRDEihtBCa4M1Fnrvf1f9JuLspqzo1smCR1Mnr7v";
  let inFlight = 0;
  let most = 0;
  let pagesAsked = 0;
  const rpc = async <T,>(method: string, params: unknown[]): Promise<T | null> => {
    const a = params[0] as string;
    if (method === "getAccountInfo") return { value: a === pool ? { owner: RAYDIUM_AMM_PROGRAM } : null } as T;
    if (method === "getSignaturesForAddress" && a === pool) {
      pagesAsked += 1;
      const o = params[1] as { before?: string; limit: number };
      // 120 recent trades, and an opening far back the background search never reaches in time.
      return (o.limit === 1000 ? Array.from({ length: 1000 }, (_, i) => ({ signature: `old${pagesAsked}-${i}` })) : Array.from({ length: 120 }, (_, i) => ({ signature: `s${i}`, blockTime: buy.blockTime }))) as T;
    }
    if (method === "getSignaturesForAddress") return [] as T;
    if (method === "getTransaction") {
      inFlight += 1;
      most = Math.max(most, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight -= 1;
      return buy as T;
    }
    return null;
  };
  const dex = (async () => new Response(JSON.stringify([{ dexId: "raydium", pairAddress: pool, pairCreatedAt: Date.now() - 86_400_000, quoteToken: { address: "So11111111111111111111111111111111111111112" }, liquidity: { usd: 1 } }]))) as typeof fetch;
  const tape = new PumpTape();
  const a = new Adopter(tape, { rpc, fetchFn: dex, gapMs: 0, backoffMs: 0, batch: 10, firstTrades: 50, backfill: 120, openingMs: 50 });
  const eta = a.request(mint);
  assert.equal(eta.state, "reading");
  assert.ok(eta.state === "reading" && eta.etaSec >= 5 && eta.etaSec <= 15, JSON.stringify(eta));
  const started = Date.now();
  assert.equal((await a.ensure(mint, 5_000)).state, "tracked");
  assert.ok(Date.now() - started < 1_000);
  // The card: the first 50, ten at a time.
  assert.equal(tape.token(mint)!.facts.buys, 50);
  assert.equal(most, 10);
  await a.idle();
  // The rest read in the background; the opening search gave up on time, the coin kept.
  assert.equal(tape.token(mint)!.facts.buys, 120);
  assert.equal(tape.token(mint)!.creator, "");
  assert.equal(tape.token(mint)!.facts.creatorPending, undefined);
});

test("a coin the long memory knew is adopted with its kept creator and launch, and its opening is not searched for", async () => {
  const { Adopter } = await import("../src/chain/adopt.ts");
  const { RAYDIUM_AMM_PROGRAM } = await import("../src/chain/launchpads.ts");
  const { PumpTape } = await import("../src/chain/pump.ts");
  const mint = "CcpN5RXTEjbRqbtuHoxyiMZorzsghbfpeyYQjSvTgS27";
  const pool = "4P4WjRDEihtBCa4M1Fnrvf1f9JuLspqzo1smCR1Mnr7v";
  const asked: string[] = [];
  const rpc = async <T,>(method: string, params: unknown[]): Promise<T | null> => {
    asked.push(`${method}:${(params[1] as { limit?: number } | undefined)?.limit ?? ""}`);
    if (method === "getAccountInfo") return { value: params[0] === pool ? { owner: RAYDIUM_AMM_PROGRAM } : null } as T;
    if (method === "getSignaturesForAddress") return [] as T;
    return null;
  };
  const dex = (async () => new Response(JSON.stringify([{ dexId: "raydium", pairAddress: pool, quoteToken: { address: "So11111111111111111111111111111111111111112" }, liquidity: { usd: 1 } }]))) as typeof fetch;
  const tape = new PumpTape();
  const a = new Adopter(tape, { rpc, fetchFn: dex, gapMs: 0, backoffMs: 0 });
  const launched = Date.now() - 30 * 86_400_000;
  assert.equal((await a.ensure(mint, 5_000, { creator: "K".padEnd(44, "k"), createdAt: launched, symbol: "OLD" })).state, "tracked");
  await a.idle();
  const t = tape.token(mint)!;
  assert.equal(t.creator, "K".padEnd(44, "k"));
  assert.equal(t.createdAt, launched);
  assert.equal(t.symbol, "OLD");
  assert.equal(t.facts.creatorPending, undefined);
  assert.equal(t.facts.adopted, true);
  assert.ok(!asked.includes("getSignaturesForAddress:1000"), asked.join(","));
  // Out of the trial and the odds like any adopted coin.
  assert.equal(tape.dueMarks(Date.now()).length, 0);
  assert.equal(tape.oddsInputs(mint, { social: false, funderExchange: false, funderMany: false }), null);
});

test("a PumpSwap pool opened by anyone for a coin still on the curve is followed but is not a graduation", async () => {
  const { PumpTape } = await import("../src/chain/pump.ts");
  const tape = new PumpTape();
  const t0 = Date.now() - 20 * 60_000;
  const mint = "Side".padEnd(44, "z");
  const side = "SidePool".padEnd(44, "z");
  const main = "MainPool".padEnd(44, "z");
  const u = "Buyer".padEnd(44, "z");
  tape.apply({ kind: "create", name: "s", symbol: "S", mint, creator: "Dev".padEnd(44, "z"), ts: t0 }, t0);
  tape.apply({ kind: "trade", mint, sol: 1, tokens: 30_000_000, isBuy: true, user: u, ts: t0 + 1_000, curveSol: 1.5 }, t0 + 1_000);
  // A third party opens a pool at 1.5 SOL on the curve: its trades count, the coin has not graduated.
  tape.apply({ kind: "pool", mint, pool: side }, t0 + 60_000);
  tape.apply({ kind: "swap", pool: side, isBuy: true, sol: 12, tokens: 1_000, user: u, ts: t0 + 61_000, poolSol: 3 }, t0 + 61_000);
  let f = tape.facts(mint)!;
  assert.equal(f.graduated, false);
  assert.equal(f.ammBuys, 1);
  assert.equal(f.poolSol, null);
  assert.ok(!tape.pulseAfter(0).some((e) => e.kind === "graduated" || e.kind === "whale"));
  // The curve completes and migrates: now it graduated, and the migration's pool is the one followed.
  tape.apply({ kind: "trade", mint, sol: 84, tokens: 700_000_000, isBuy: true, user: u, ts: t0 + 120_000, curveSol: 85 }, t0 + 120_000);
  tape.apply({ kind: "complete", mint }, t0 + 120_000);
  tape.apply({ kind: "pool", mint, pool: main }, t0 + 125_000);
  tape.apply({ kind: "swap", pool: main, isBuy: true, sol: 1, tokens: 1_000, user: u, ts: t0 + 126_000, poolSol: 86 }, t0 + 126_000);
  f = tape.facts(mint)!;
  assert.equal(f.graduated, true);
  assert.equal(f.poolSol, 86);
  assert.equal(tape.pulseAfter(0).filter((e) => e.kind === "graduated").length, 1);
});

test("a pool opened when the curve sits at its end is the migration, even with the complete event missed", async () => {
  const { PumpTape } = await import("../src/chain/pump.ts");
  const tape = new PumpTape();
  const t0 = Date.now() - 20 * 60_000;
  const mint = "Late".padEnd(44, "z");
  tape.apply({ kind: "create", name: "l", symbol: "L", mint, creator: "Dev".padEnd(44, "z"), ts: t0 }, t0);
  tape.apply({ kind: "trade", mint, sol: 85, tokens: 790_000_000, isBuy: true, user: "B".padEnd(44, "z"), ts: t0 + 1_000, curveSol: 84.9 }, t0 + 1_000);
  tape.apply({ kind: "pool", mint, pool: "P".padEnd(44, "z") }, t0 + 5_000);
  assert.equal(tape.facts(mint)!.graduated, true);
});
