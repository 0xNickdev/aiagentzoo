import type { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";
import { deployerOf, exchangeOf, launcherOf } from "./exchanges.ts";
import type { PumpTape } from "./pump.ts";

/**
 * Cabals: wallets that work as one hand, read from the long memory. Four ties join two wallets:
 *   - the same wallet paid for both creators (an exchange or a launcher ties no one);
 *   - a wallet keeps sniping a creator's launches (crew);
 *   - two first-second wallets were flagged a ring on the same launch (they snipe launches together);
 *   - a wallet bought in the launch block of the same creator's launches twice or more.
 * Every connected set of three wallets or more is a cabal, with the record of all its members: launches, dumps,
 * snipes, when it was first and last seen. Rebuilt every hour from the memory, a slice at a time, so the stream
 * never waits on it. Each cabal keeps its number for as long as its oldest wallet stays in it.
 */

export interface Cabal {
  id: number;
  wallets: number;
  launches: number;
  dumped: number;
  graduated: number;
  snipes: number;
  firstSeen: number;
  lastSeen: number;
  /** Up to 200 members: wallet, what it did. */
  members: Array<{ wallet: string; launches: number; dumped: number; snipes: number; crewHits: number; bundleHits: number }>;
}

const MIN_WALLETS = 3;
/** A wallet this busy is a platform or a bot that touches everything, not a member: it ties no one together. */
const HUB_LAUNCHES = 150;
const HUB_SNIPES = 150;
/** No cabal is bigger than this: when one is, the most-tied wallets are hubs and are taken out, until it fits. */
const MAX_WALLETS = 400;
const DEGREE_STEPS = [40, 24, 16, 10, 6, 4];
const MEMBERS_KEPT = 200;
const SLICE = 400;
/** Rows read between two turns of the event loop. */
const ROWS = 4_000;
/** A wallet id and a creator id as one number: ids stay far under this. */
const PAIR = 2 ** 26;
const F_RING = 4;

const pause = () => new Promise<void>((r) => setImmediate(r));

class UnionFind {
  private readonly parent = new Map<number, number>();
  find(x: number): number {
    if (!this.parent.has(x)) this.parent.set(x, x);
    let root = x;
    while (this.parent.get(root) !== root) root = this.parent.get(root)!;
    while (x !== root) {
      const next = this.parent.get(x)!;
      this.parent.set(x, root);
      x = next;
    }
    return root;
  }
  union(a: number, b: number): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) this.parent.set(ra, rb);
  }
  members(): Map<number, number[]> {
    const out = new Map<number, number[]>();
    for (const x of this.parent.keys()) {
      const r = this.find(x);
      const list = out.get(r) ?? [];
      list.push(x);
      out.set(r, list);
    }
    return out;
  }
}

export class CabalIndex {
  private readonly db: DatabaseSync;
  private list: Cabal[] = [];
  private building = false;
  builtAt = 0;

  constructor(db: DatabaseSync) {
    this.db = db;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS cabals (
        id INTEGER PRIMARY KEY,
        key_wallet INTEGER NOT NULL UNIQUE,
        body TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS cabal_wallets (
        wallet TEXT PRIMARY KEY,
        cabal_id INTEGER NOT NULL
      ) WITHOUT ROWID;
    `);
    this.load();
  }

  /** What was built last, from the table, so a restart answers at once (and the main thread after a worker's build). */
  load(): void {
    const rows = this.db.prepare("SELECT id, body, updated_at FROM cabals ORDER BY id").all() as Array<{ id: number; body: string; updated_at: number }>;
    const list: Cabal[] = [];
    for (const r of rows) {
      try {
        list.push({ ...(JSON.parse(r.body) as Omit<Cabal, "id">), id: Number(r.id) });
        this.builtAt = Math.max(this.builtAt, Number(r.updated_at));
      } catch {
        /* a broken row is skipped */
      }
    }
    this.list = list.sort((a, b) => b.dumped - a.dumped || b.launches - a.launches);
  }

  /** One wallet's cabal, by the table's key: loading every member into a map held north 3 s after each build. */
  private ofStmt: ReturnType<DatabaseSync["prepare"]> | null = null;

  /** The cabal a wallet belongs to, if any. */
  of(wallet: string): number | null {
    this.ofStmt ??= this.db.prepare("SELECT cabal_id FROM cabal_wallets WHERE wallet = ?");
    const r = this.ofStmt.get(wallet) as { cabal_id: number } | undefined;
    return r ? Number(r.cabal_id) : null;
  }

  get(id: number): Cabal | null {
    return this.list.find((c) => c.id === id) ?? null;
  }

  /** The cabals with the most dumps first. */
  top(limit = 50): Cabal[] {
    return this.list.slice(0, limit);
  }

  count(): number {
    return this.list.length;
  }

  /** Walks the memory and rebuilds every cabal. Returns how many; 0 while another build runs. */
  async build(now = Date.now(), log: (m: string) => void = () => {}): Promise<number> {
    if (this.building) return 0;
    this.building = true;
    try {
      const uf = new UnionFind();
      const hot = (w: string) => exchangeOf(w) !== null || launcherOf(w) !== null;
      // Hubs: launchpad deployers, ticker farms and bots that snipe everything would glue every cabal into one.
      const hubs = new Set<number>();
      // Every read below is walked a few thousand rows at a time: read whole, each one held the node for seconds,
      // once an hour, and a scan that landed there waited.
      const each = async <T>(sql: string, args: Array<number | string>, row: (r: T) => void): Promise<number> => {
        let n = 0;
        for (const r of this.db.prepare(sql).iterate(...args)) {
          row(r as T);
          if (++n % ROWS === 0) await pause();
        }
        await pause();
        return n;
      };
      await each<{ id: number; wallet: string }>("SELECT id, wallet FROM wallets WHERE launches >= ? OR snipes >= ?", [HUB_LAUNCHES, HUB_SNIPES], (r) => hubs.add(Number(r.id)));
      await each<{ id: number; wallet: string }>("SELECT id, wallet FROM wallets", [], (r) => {
        if (deployerOf(r.wallet) || hot(r.wallet)) hubs.add(Number(r.id));
      });
      const edges: Array<[number, number]> = [];
      const tie = (a: number, b: number) => {
        if (a !== b && !hubs.has(a) && !hubs.has(b)) edges.push([a, b]);
      };
      await pause();
      // Ties through a funder: every creator a wallet paid for, unless that wallet is everyone's.
      const byFunder = new Map<string, Set<number>>();
      const funded = await each<{ funder: string; creator_id: number }>("SELECT funder, creator_id FROM tokens WHERE funder IS NOT NULL", [], (r) => {
        if (hot(r.funder)) return;
        const set = byFunder.get(r.funder) ?? new Set();
        set.add(Number(r.creator_id));
        byFunder.set(r.funder, set);
      });
      for (const set of byFunder.values()) {
        const list = [...set].filter((c) => !hubs.has(c));
        for (let k = 1; k < list.length; k++) tie(list[0]!, list[k]!);
      }
      await pause();
      // Crew: a wallet in a creator's launches again and again.
      const crew = await each<{ w: number; c: number }>("SELECT wt.wallet_id AS w, t.creator_id AS c FROM wallet_tokens wt JOIN tokens t ON t.id = wt.token_id WHERE wt.role = 3", [], (r) => tie(Number(r.w), Number(r.c)));
      // The launch block, twice for the same creator. Counted here, row by row: grouped in SQL, nothing came back
      // until the whole table had been sorted. Wallet and creator ids are small integers, so a pair fits one number.
      const once = new Set<number>();
      const twice = new Set<number>();
      await each<{ w: number; c: number }>("SELECT wt.wallet_id AS w, t.creator_id AS c FROM wallet_tokens wt JOIN tokens t ON t.id = wt.token_id WHERE wt.role = 2", [], (r) => {
        const k = Number(r.w) * PAIR + Number(r.c);
        if (!once.has(k)) once.add(k);
        else if (!twice.has(k)) {
          twice.add(k);
          tie(Number(r.w), Number(r.c));
        }
      });
      const bundles = twice.size;
      once.clear();
      // Rings: first-second wallets flagged as sniping together, token by token, a slice at a time.
      const ids: number[] = [];
      await each<{ id: number }>("SELECT id FROM tokens ORDER BY id", [], (r) => ids.push(Number(r.id)));
      const bodyOf = this.db.prepare("SELECT body FROM tokens WHERE id = ?");
      for (let i = 0; i < ids.length; i += SLICE) {
        for (const id of ids.slice(i, i + SLICE)) {
          const row = bodyOf.get(id) as { body: Uint8Array } | undefined;
          if (!row) continue;
          let e: Array<[number, number, number, number, number, number, number]>;
          try {
            e = (JSON.parse(Buffer.from(row.body).toString("utf8")) as { e?: typeof e }).e ?? [];
          } catch {
            continue;
          }
          const ring = e.filter((x) => (x[5] & F_RING) !== 0).map((x) => x[0]).filter((w) => !hubs.has(w));
          for (let k = 1; k < ring.length; k++) tie(ring[0]!, ring[k]!);
        }
        await pause();
      }
      // The sets: a wallet tied to more others than a step allows is a hub for that pass; the steps tighten until no
      // set is bigger than MAX_WALLETS, so a few bridge wallets never fold every cabal into one.
      let sets = new Map<number, number[]>();
      for (const step of [Infinity, ...DEGREE_STEPS]) {
        const degree = new Map<number, Set<number>>();
        for (const [a, b] of edges) {
          (degree.get(a) ?? degree.set(a, new Set()).get(a)!).add(b);
          (degree.get(b) ?? degree.set(b, new Set()).get(b)!).add(a);
        }
        const out = new Set<number>();
        for (const [w, d] of degree) if (d.size > step) out.add(w);
        const pass = new UnionFind();
        for (const [a, b] of edges) if (!out.has(a) && !out.has(b)) pass.union(a, b);
        sets = pass.members();
        let largest = 0;
        for (const m of sets.values()) largest = Math.max(largest, m.length);
        await pause();
        if (largest <= MAX_WALLETS) break;
      }
      void uf;
      // Each set with its members' record.
      const walletOf = this.db.prepare("SELECT wallet, launches, dumped, snipes, crew_hits, bundle_hits, first_seen, last_seen FROM wallets WHERE id = ?");
      const graduatedOf = this.db.prepare("SELECT count(*) AS n FROM tokens WHERE creator_id = ? AND graduated_at IS NOT NULL");
      const built: Array<{ key: number; cabal: Omit<Cabal, "id">; walletIds: number[] }> = [];
      let n = 0;
      for (const [, ids] of sets) {
        if (ids.length < MIN_WALLETS) continue;
        const members: Cabal["members"] = [];
        let launches = 0, dumped = 0, graduated = 0, snipes = 0, firstSeen = Infinity, lastSeen = 0;
        const sorted = [...ids].sort((a, b) => a - b);
        for (const id of sorted) {
          const w = walletOf.get(id) as { wallet: string; launches: number; dumped: number; snipes: number; crew_hits: number; bundle_hits: number; first_seen: number; last_seen: number } | undefined;
          if (!w) continue;
          launches += Number(w.launches);
          dumped += Number(w.dumped);
          snipes += Number(w.snipes);
          if (Number(w.launches) > 0) graduated += Number((graduatedOf.get(id) as { n: number }).n);
          firstSeen = Math.min(firstSeen, Number(w.first_seen));
          lastSeen = Math.max(lastSeen, Number(w.last_seen));
          members.push({ wallet: w.wallet, launches: Number(w.launches), dumped: Number(w.dumped), snipes: Number(w.snipes), crewHits: Number(w.crew_hits), bundleHits: Number(w.bundle_hits) });
        }
        if (members.length < MIN_WALLETS) continue;
        members.sort((a, b) => b.launches + b.snipes - (a.launches + a.snipes));
        built.push({ key: sorted[0]!, cabal: { wallets: members.length, launches, dumped, graduated, snipes, firstSeen: Number.isFinite(firstSeen) ? firstSeen : now, lastSeen, members: members.slice(0, MEMBERS_KEPT) }, walletIds: sorted });
        if (++n % 200 === 0) await pause();
      }
      // Written in short transactions of CHUNK cabals, with a pause between: this store is the main thread's history too,
      // and one transaction over the whole set held its write lock for minutes, so every history write on the main thread
      // waited out its 5 s busy timeout (north, 15 Dec: 4-5 s freezes for three minutes every hour). Numbers stay with their
      // oldest wallet, new cabals get the next number; links and cabals not seen in this build are removed after.
      const CHUNK = 200;
      const tx = (fn: () => void) => {
        this.db.exec("BEGIN IMMEDIATE");
        try {
          fn();
          this.db.exec("COMMIT");
        } catch (error) {
          this.db.exec("ROLLBACK");
          throw error;
        }
      };
      const upsert = this.db.prepare("INSERT INTO cabals (key_wallet, body, updated_at) VALUES (?, ?, ?) ON CONFLICT (key_wallet) DO UPDATE SET body = excluded.body, updated_at = excluded.updated_at RETURNING id");
      const link = this.db.prepare("INSERT OR REPLACE INTO cabal_wallets (wallet, cabal_id) VALUES (?, ?)");
      const keep = new Set<string>();
      for (let i = 0; i < built.length; i += CHUNK) {
        tx(() => {
          for (const b of built.slice(i, i + CHUNK)) {
            const id = Number((upsert.get(b.key, JSON.stringify(b.cabal), now) as { id: number | bigint }).id);
            for (const m of b.cabal.members) {
              link.run(m.wallet, id);
              keep.add(m.wallet);
            }
          }
        });
        await pause();
      }
      const stale = (this.db.prepare("SELECT wallet FROM cabal_wallets").all() as Array<{ wallet: string }>).map((r) => r.wallet).filter((w) => !keep.has(w));
      const unlink = this.db.prepare("DELETE FROM cabal_wallets WHERE wallet = ?");
      for (let i = 0; i < stale.length; i += CHUNK * 5) {
        tx(() => {
          for (const w of stale.slice(i, i + CHUNK * 5)) unlink.run(w);
        });
        await pause();
      }
      const dropOld = this.db.prepare("DELETE FROM cabals WHERE id IN (SELECT id FROM cabals WHERE updated_at < ? LIMIT 500)");
      for (;;) {
        let gone = 0;
        tx(() => {
          gone = Number(dropOld.run(now).changes);
        });
        if (!gone) break;
        await pause();
      }
      this.load();
      this.builtAt = now;
      log(`cabals: ${this.list.length} from ${funded} funded launches, ${crew} crew hits, ${bundles} repeat bundlers`);
      return this.list.length;
    } finally {
      this.building = false;
    }
  }

  /** The tokens a cabal's creators have on the tape right now, newest first. */
  live(id: number, tape: PumpTape, limit = 12): Array<{ mint: string; symbol: string; creator: string; createdAt: number }> {
    const c = this.get(id);
    if (!c) return [];
    const out: Array<{ mint: string; symbol: string; creator: string; createdAt: number }> = [];
    for (const m of c.members) {
      const p = tape.creator(m.wallet);
      if (!p) continue;
      for (const l of p.recent) out.push({ mint: l.mint, symbol: l.symbol, creator: m.wallet, createdAt: l.createdAt });
    }
    return out.sort((a, b) => b.createdAt - a.createdAt).slice(0, limit);
  }
}

/**
 * Rebuilds the cabals now and then every hour. With `dbPath` the build runs on its own thread with its own connection
 * to the store (cabals-worker.ts) and this thread only reads the result back: on north the build's loops between reads
 * (the hub passes, the funder ties, the member records) held the event loop 1 to 4 s at a time even sliced.
 */
export function startCabals(index: CabalIndex, { log = () => {}, everyMs = 3_600_000, delayMs = 60_000, dbPath }: { log?: (m: string) => void; everyMs?: number; delayMs?: number; dbPath?: string } = {}): () => void {
  let worker: Worker | null = null;
  let busy = false;
  const inWorker = () => {
    if (busy) return;
    busy = true;
    if (!worker) {
      worker = new Worker(new URL("./cabals-worker.ts", import.meta.url), { workerData: { dbPath }, execArgv: process.execArgv });
      worker.unref();
      worker.on("message", (m: { t: "log"; m: string } | { t: "done"; n: number } | { t: "failed"; m: string }) => {
        if (m.t === "log") return log(m.m);
        busy = false;
        if (m.t === "failed") return log(`cabals failed: ${m.m.slice(0, 120)}`);
        index.load();
        index.builtAt = Date.now();
      });
      worker.on("error", (e) => log(`cabals worker failed: ${e.message.slice(0, 120)}`));
      worker.on("exit", () => {
        worker = null;
        busy = false;
      });
    }
    worker.postMessage("build");
  };
  const run = dbPath ? inWorker : () => void index.build(Date.now(), log).catch((e) => log(`cabals failed: ${(e as Error).message?.slice(0, 120)}`));
  const first = setTimeout(run, delayMs);
  const timer = setInterval(run, everyMs);
  first.unref?.();
  timer.unref?.();
  return () => {
    clearTimeout(first);
    clearInterval(timer);
    void worker?.terminate();
  };
}
