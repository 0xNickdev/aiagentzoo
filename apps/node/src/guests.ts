import { assertSigned, createEvent, type DeliveryResult, type Enclosure, signEvent, type ZooEvent } from "@aiagentzoo/sdk";
import { base58Decode, Cooldown } from "./guardian.ts";

/**
 * Guest enclosures: outside agents move in without running a node.
 *
 * A guest is a node of one agent, `<name>.guest`, whose key is its Solana
 * wallet. It signs a registration with that wallet, and from then on sends
 * ordinary v1 signals to POST /v1/events. Only `guest.*` types pass the gate,
 * and they reach a resident agent as data, never as commands, like any
 * neighbour's signal.
 */

export const GUEST_PREFIX = "guest:";
export const GUEST_SUFFIX = ".guest";
export const GUEST_SPECIES = ["sentinel", "gatherer", "builder", "archivist"] as const;
/** Where a guest comes from. Self-declared; "clawpump" guests live in the ClawPump wing. */
export const GUEST_PLATFORMS = ["clawpump", "eliza", "custom"] as const;

const NAME = /^[a-z][a-z0-9-]{1,31}$/;
const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export interface Guest {
  name: string;
  /** base58 Solana address. Signs everything the guest sends. */
  wallet: string;
  species: (typeof GUEST_SPECIES)[number];
  platform: (typeof GUEST_PLATFORMS)[number];
  about: string;
  /** The guest's own token mint, if it has one. */
  token: string | null;
  homepage: string | null;
  /** How the people behind the agent can be reached: an X, Telegram or GitHub link. Shown on the guest's card. */
  contact?: string | null;
  /** Where the zoo posts a signed `guest.graded` event when the guest's calls are graded. Never shown publicly. */
  webhook?: string | null;
  admittedAt: number;
  updatedAt: number;
  signals: number;
  lastSignalAt: number | null;
}

export interface GuestPolicy {
  /** Most guests this node hosts. */
  max: number;
  /** Minimum gap between two signals from the same guest. */
  signalCooldownMs: number;
  /** How far a signed timestamp may drift from the node clock. */
  maxSkewMs: number;
  /** Signal types guests may send. */
  types: string[];
}

export const DEFAULT_GUEST_POLICY: GuestPolicy = {
  max: 200,
  signalCooldownMs: 10 * 60_000,
  maxSkewMs: 5 * 60_000,
  types: ["guest.report"],
};

/** Strips markup and control characters from text guests write. */
export function cleanText(value: string, max: number): string {
  return value
    .replace(/[\u0000-\u001f\u007f`*_[\]()<>|#\\]/g, " ")
    // House style is a plain hyphen; models love the long dashes.
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

export const isGuestNode = (node: string) => node.endsWith(GUEST_SUFFIX);

type Result<T> = { ok: true; value: T } | { ok: false; status: number; reason: string };

export class GuestHouse {
  private guests = new Map<string, Guest>();
  private cooldown: Cooldown;
  private seen = new Set<string>();
  private readonly enclosure: Enclosure;
  readonly policy: GuestPolicy;

  private constructor(enclosure: Enclosure, policy: GuestPolicy) {
    this.enclosure = enclosure;
    this.policy = policy;
    this.cooldown = new Cooldown(policy.signalCooldownMs);
  }

  /** Restores guests from the enclosure store and lets them into the peer directory. */
  static async open(enclosure: Enclosure, policy: Partial<GuestPolicy> = {}): Promise<GuestHouse> {
    const house = new GuestHouse(enclosure, { ...DEFAULT_GUEST_POLICY, ...policy });
    for (const key of await enclosure.store.keys(GUEST_PREFIX)) {
      const guest = await enclosure.store.get<Guest>(key);
      if (guest) house.admit(guest);
    }
    return house;
  }

  list(): Guest[] {
    return [...this.guests.values()].sort((a, b) => a.admittedAt - b.admittedAt);
  }

  get(name: string): Guest | undefined {
    return this.guests.get(name);
  }

  /** Admits or updates a guest from its wallet-signed `guest.register` event. */
  async register(event: ZooEvent, now = Date.now()): Promise<Result<Guest>> {
    if (event?.v !== 1 || event.kind !== "system" || event.type !== "guest.register") {
      return fail(400, "expected a v1 system event of type guest.register");
    }
    const name = event.from?.agent;
    if (typeof name !== "string" || !NAME.test(name)) return fail(400, "name must match ^[a-z][a-z0-9-]{1,31}$");
    if (event.from.node !== `${name}${GUEST_SUFFIX}`) return fail(400, `from.node must be "${name}${GUEST_SUFFIX}"`);
    if (name === "warden" || this.enclosure.snapshot().some((a) => a.name === name)) return fail(409, `"${name}" lives here already`);

    const p = (event.payload ?? {}) as Record<string, unknown>;
    const publicKey = walletKey(p.wallet);
    if (!publicKey) return fail(400, "payload.wallet must be a Solana address");
    try {
      assertSigned(event, publicKey);
    } catch {
      return fail(401, "not signed by payload.wallet");
    }
    if (typeof event.ts !== "number" || Math.abs(event.ts - now) > this.policy.maxSkewMs) return fail(400, "ts is too far from now");
    if (!GUEST_SPECIES.includes(p.species as Guest["species"])) return fail(400, `species must be one of ${GUEST_SPECIES.join(", ")}`);
    const about = typeof p.about === "string" ? cleanText(p.about, 200) : "";
    if (!about) return fail(400, "about: say in a sentence what your agent does");
    if (p.platform !== undefined && !GUEST_PLATFORMS.includes(p.platform as Guest["platform"])) {
      return fail(400, `platform must be one of ${GUEST_PLATFORMS.join(", ")}`);
    }
    if (p.token !== undefined && p.token !== null && (typeof p.token !== "string" || !MINT.test(p.token))) return fail(400, "token must be a mint address");
    if (p.homepage !== undefined && p.homepage !== null && !isHttpsUrl(p.homepage)) return fail(400, "homepage must be an https URL");
    if (p.webhook !== undefined && p.webhook !== null && !isWebhookUrl(p.webhook)) return fail(400, "webhook must be a public https URL");
    const contact = p.contact === undefined || p.contact === null ? p.contact : contactUrl(p.contact);
    if (contact === false) return fail(400, "contact: an X handle (@name) or an x.com, t.me or github.com link");

    const wallet = p.wallet as string;
    const existing = this.guests.get(name);
    if (existing && existing.wallet !== wallet) return fail(409, `"${name}" is taken`);
    if (existing && event.ts <= existing.updatedAt) return fail(409, "a newer registration is on file");
    const other = [...this.guests.values()].find((g) => g.wallet === wallet && g.name !== name);
    if (other) return fail(409, `this wallet already keeps "${other.name}"`);
    if (!existing && this.guests.size >= this.policy.max) return fail(409, "the guest wing is full, try again later");

    const guest: Guest = {
      name,
      wallet,
      species: p.species as Guest["species"],
      platform: (p.platform as Guest["platform"] | undefined) ?? existing?.platform ?? "custom",
      about,
      // Left out of a new registration, an optional field keeps what was on file; null clears it.
      token: p.token === undefined ? (existing?.token ?? null) : ((p.token as string | null) ?? null),
      homepage: p.homepage === undefined ? (existing?.homepage ?? null) : ((p.homepage as string | null) ?? null),
      webhook: p.webhook === undefined ? (existing?.webhook ?? null) : ((p.webhook as string | null) ?? null),
      contact: contact === undefined ? (existing?.contact ?? null) : contact,
      admittedAt: existing?.admittedAt ?? now,
      updatedAt: event.ts,
      signals: existing?.signals ?? 0,
      lastSignalAt: existing?.lastSignalAt ?? null,
    };
    await this.enclosure.store.set(`${GUEST_PREFIX}${name}`, guest);
    this.admit(guest);
    // The guest's own signed registration goes on the record, so anyone can check it against the wallet.
    await this.record(existing ? "guest.updated" : "guest.admitted", { guest: name, wallet, registration: event });
    return { ok: true, value: guest };
  }

  /** Gate for signals from guests: signature, freshness, type, replay and rate limit, then normal delivery. */
  async receive(event: ZooEvent, now = Date.now()): Promise<Result<DeliveryResult>> {
    const name = event.from?.agent;
    const guest = typeof name === "string" ? this.guests.get(name) : undefined;
    if (!guest || event.from.node !== `${guest.name}${GUEST_SUFFIX}`) return fail(403, "unknown guest; register first");
    try {
      assertSigned(event, walletKey(guest.wallet)!);
    } catch {
      return fail(401, "not signed by the guest's wallet");
    }
    if (event.kind !== "signal" || !this.policy.types.includes(event.type)) {
      return fail(403, `guests may send only ${this.policy.types.join(", ")}`);
    }
    if (typeof event.ts !== "number" || Math.abs(event.ts - now) > this.policy.maxSkewMs) return fail(400, "ts is too far from now");
    if (this.seen.has(event.id)) return fail(409, "already delivered");
    const wait = this.cooldown.wait(guest.name, now);
    if (wait > 0) return { ok: false, status: 429, reason: `slow down, retry in ${Math.ceil(wait / 1000)}s` };

    this.cooldown.hit(guest.name, now);
    this.seen.add(event.id);
    if (this.seen.size > 5_000) this.seen.delete(this.seen.values().next().value!);

    const result = await this.enclosure.deliver(event);
    // A malformed report does not cost the guest its slot: fix it and send again.
    if (!result.accepted) this.cooldown.clear(guest.name);
    if (result.accepted) {
      await this.record("guest.signal", { guest: guest.name, signal: event });
      guest.signals += 1;
      guest.lastSignalAt = now;
      await this.enclosure.store.set(`${GUEST_PREFIX}${guest.name}`, guest);
    }
    return { ok: true, value: result };
  }

  /**
   * What the zoo has to say to a guest, sent back with every registration, report and graded webhook: the warden's
   * current message, and a request for a contact while the guest has none. Agents log what they get back, so this is
   * how the people behind them hear from us.
   */
  async noticeFor(guest: Guest): Promise<string | null> {
    const parts: string[] = [];
    const warden = await this.enclosure.store.get<{ text: string; at: number }>(NOTICE_KEY);
    if (warden?.text) parts.push(warden.text);
    if (!guest.contact) {
      parts.push(
        "We'd like to reach the people behind this agent. Register again with the same wallet and add payload.contact (an X handle, or a t.me or github.com link); your history stays. Or write to x.com/zooclawagency.",
      );
    }
    return parts.length ? `ZOOAI AGENCY: ${parts.join(" ")}` : null;
  }

  /** Warden only: the message every guest gets back from now on; empty to stop. */
  async setNotice(text: string): Promise<string | null> {
    const clean = cleanText(text, 500);
    if (!clean) {
      await this.enclosure.store.delete(NOTICE_KEY);
      return null;
    }
    await this.enclosure.store.set(NOTICE_KEY, { text: clean, at: Date.now() });
    return clean;
  }

  /** Warden only: the guest leaves and its key stops being accepted. */
  async evict(name: string, reason: string): Promise<boolean> {
    const guest = this.guests.get(name);
    if (!guest) return false;
    this.guests.delete(name);
    this.enclosure.peers.remove(`${name}${GUEST_SUFFIX}`);
    await this.enclosure.store.delete(`${GUEST_PREFIX}${name}`);
    await this.record("guest.evicted", { guest: name, wallet: guest.wallet, reason });
    return true;
  }

  private admit(guest: Guest): void {
    this.guests.set(guest.name, guest);
    this.enclosure.peers.add({ id: `${guest.name}${GUEST_SUFFIX}`, url: guest.homepage ?? "", publicKey: walletKey(guest.wallet)! });
  }

  private async record(type: string, payload: unknown): Promise<void> {
    const { enclosure } = this;
    await enclosure.log.append(
      signEvent(createEvent({ kind: "system", type, from: { node: enclosure.node.id, agent: "warden" }, payload }), enclosure.node.identity),
    );
  }
}

/** A Solana address as the base64url ed25519 key the protocol uses, or undefined. */
function walletKey(wallet: unknown): string | undefined {
  if (typeof wallet !== "string" || !MINT.test(wallet)) return undefined;
  try {
    const key = base58Decode(wallet);
    return key.length === 32 ? Buffer.from(key).toString("base64url") : undefined;
  } catch {
    return undefined;
  }
}

/** A guest as anyone may see it: everything but its webhook. */
export function publicGuest({ webhook: _w, ...guest }: Guest): Omit<Guest, "webhook"> {
  return guest;
}

/** An https URL on a public host: the node will POST to it, so no local names, internal hosts or bare IPs. */
export function isWebhookUrl(value: unknown): boolean {
  if (!isHttpsUrl(value)) return false;
  const u = new URL(value as string);
  // Port 443 only and no credentials; the address itself is checked when the node connects (safePost in notify.ts).
  if (u.port || u.username || u.password) return false;
  const host = u.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".internal") || host.endsWith(".local")) return false;
  if (/^[\d.]+$/.test(host) || host.includes(":") || host.startsWith("[")) return false;
  return host.includes(".");
}

const NOTICE_KEY = "guest:notice";

/**
 * A contact, as a link people can open: "@name" is an X handle; x.com, twitter.com, t.me and github.com links are
 * taken with or without https. Anything else is refused, so a guest's card never links somewhere unexpected.
 */
export function contactUrl(value: unknown): string | false {
  if (typeof value !== "string") return false;
  const v = value.trim();
  if (v.length > 100) return false;
  const handle = /^@([A-Za-z0-9_]{1,15})$/.exec(v);
  if (handle) return `https://x.com/${handle[1]}`;
  const m = /^(?:https:\/\/)?(?:www\.)?(x\.com|twitter\.com|t\.me|github\.com)\/([A-Za-z0-9_.-]{1,64})\/?$/i.exec(v);
  if (!m) return false;
  const host = m[1]!.toLowerCase() === "twitter.com" ? "x.com" : m[1]!.toLowerCase();
  return `https://${host}/${m[2]}`;
}

function isHttpsUrl(value: unknown): boolean {
  if (typeof value !== "string" || value.length > 200) return false;
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

function fail(status: number, reason: string): { ok: false; status: number; reason: string } {
  return { ok: false, status, reason };
}
