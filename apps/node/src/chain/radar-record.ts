import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync } from "node:fs";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import { confirms, curveCap, featuresOf, FROZEN, type Frozen, judge, type Mark20, type MarkRow, type Tier } from "./radar.ts";

/**
 * The radar's track record: every 5-minute reading since the freeze, scored by the frozen models the way trial.js
 * does, graded once it is 30 hours old against what the long memory says came after; plus the live signals in
 * radar.jsonl once a day old. A second record holds only the confirmed picks: the same minute-20 rule the live radar
 * applies (up 20% since minute five or graduated, dev sold under half), measured from the minute-20 cap, so the past
 * is recomputed the way the live radar now works. The marks file is read once from the start and then only from where it ended, so an
 * hourly update costs the last hour of readings and a few hundred lookups. Runs in the background worker.
 */

export const GRADE_AFTER_MS = 30 * 3_600_000;
export const LIVE_SETTLED_MS = 24 * 3_600_000;
/** A graduation counts when the coin also reached this cap (SOL): a curve filled and dumped at once is not a run. */
export const CLEAN_GRAD_CAP = 350;
/** A curve this full (SOL in it) is done: its cap is the full-curve placeholder, not a price. Same line as the tape's. */
export const FULL_CURVE_SOL = 80;

type TokenRow = { id: number; symbol: string; creator_id: number; created_at: number; cap_peak: number | null; cap_peak_at: number | null; graduated_at: number | null; peak_curve_sol?: number | null };

/**
 * A coin whose peak the curve cannot explain: never graduated, yet a peak well past a full pump.fun curve (411 SOL).
 * Its trades were not priced on the standard curve, so its peak is no price: it is left out of the record.
 */
export function offCurve(t: TokenRow): boolean {
  return t.graduated_at == null && t.cap_peak != null && t.cap_peak > curveCap(FULL_CURVE_SOL + 5) * 1.1;
}

/**
 * A minute-5 reading washed by a few wallets: the top five did 90%+ of the buying and the SOL that went in is five
 * times what stayed in the curve (and 20 SOL at least). Its curve sits near the launch cap while the tape shows hundreds of buys, so the
 * minute-5 cap is no entry anyone got: the reading is left out of the record.
 */
export function washed(x: { curveSol: number | null; solIn: number | null; top5BuyingPct: number | null }): boolean {
  return (x.top5BuyingPct ?? 0) >= 90 && (x.solIn ?? 0) >= Math.max(20, 5 * (x.curveSol ?? 0));
}

export interface RecordRow {
  mint: string;
  symbol: string;
  /** When the radar would have said it (the 5-minute reading), ms. */
  at: number;
  capAtSignal: number;
  /** The highest cap after the signal, SOL. */
  peakCap: number;
  /** peakCap over capAtSignal. */
  multiple: number;
  graduated: boolean;
  tier: Tier;
  /** Also fired live on the radar (radar.jsonl), not only in the silent trial. */
  live: boolean;
  /** In the confirmed record: the cap at minute five (capAtSignal is then the cap at minute twenty). */
  capAt5?: number;
}

export interface Rates {
  n: number;
  graduated: number;
  x2: number;
  x5: number;
  x10: number;
  medianX: number | null;
}

export interface RadarRecord {
  builtAt: number;
  frozenAt: number;
  gradedAfterHours: number;
  /** The best runners from signal to peak, 3x or more, best first. */
  top: RecordRow[];
  /** Every graded pick, strong and watch. */
  picks: Rates & { strong: number; watch: number };
  /** A random graded 5-minute reading, for comparison. */
  base: Rates;
  /** Every coin on its curve at minute twenty, from its minute-20 cap: what the confirmed record is measured against. */
  alive20: Rates;
  /** Those of them that passed the minute-20 rule, picked by the minute-5 model or not. */
  rule20: Rates;
  /** Picks confirmed at minute twenty, from confirmation to peak; perDay over the graded days since the freeze. */
  confirmed: Rates & { perDay: number | null; top: RecordRow[] };
}

/** A pick's confirmation: the minute-20 time and cap, and what came after it. */
interface Conf {
  at: number;
  c20: number;
  peak: number;
  graduated: boolean;
}

interface Pending {
  mint: string;
  at: number;
  createdAt: number;
  x: MarkRow;
}
interface Graded {
  mint: string;
  at: number;
  c5: number;
  peak: number;
  graduated: boolean;
  tier: Tier;
  conf: Conf | null;
}

/** A minute-20 reading, kept as numbers only: [at, createdAt, curveSol (NaN for null), creatorSoldPct (NaN for null), graduated 0/1]. */
type M20 = [number, number, number, number, number];
const num = (v: number | null | undefined) => (typeof v === "number" ? v : NaN);
const orNull = (v: number) => (Number.isNaN(v) ? null : v);

/** The fields of a 5-minute reading the frozen models read, and nothing else: the record holds 30 hours of them. */
function slim(x: MarkRow): MarkRow {
  return {
    mint: x.mint, min: x.min, at: x.at, createdAt: x.createdAt, graduated: x.graduated, buyers: x.buyers, buys: x.buys, sells: x.sells,
    curveSol: x.curveSol, solIn: x.solIn, top5BuyingPct: x.top5BuyingPct, churnPct: x.churnPct, creatorSoldPct: x.creatorSoldPct,
    earlyHeldPct: x.earlyHeldPct, bundlersPeakPct: x.bundlersPeakPct, bundledSol: x.bundledSol,
  };
}

const KEEP_M20_MS = 8 * 24 * 3_600_000;
const r1 = (v: number) => Math.round(v * 10) / 10;

function rates(xs: number[], grads: number): Rates {
  const s = [...xs].sort((a, b) => a - b);
  return {
    n: xs.length,
    graduated: grads,
    x2: xs.filter((v) => v >= 2).length,
    x5: xs.filter((v) => v >= 5).length,
    x10: xs.filter((v) => v >= 10).length,
    medianX: s.length ? r1(s[Math.floor(s.length / 2)]!) : null,
  };
}

export class RecordBuilder {
  private offset = 0;
  private rest = "";
  private pending: Pending[] = [];
  private picks = new Map<string, Graded>();
  /** Minute-20 readings since the freeze, by mint, for the confirmation; older than 8 days they leave. */
  private m20 = new Map<string, M20>();
  /** Minute-20 marks of radar.jsonl candidates without a stage, taken before grading frees them. */
  private open: Mark20[] = [];
  /** Multiples of every graded reading, rounded to 0.1, and graduations: the base rate. */
  private base = { xs: [] as number[], grads: 0 };
  /**
   * The same from minute twenty, for the confirmed record to stand against: every coin still on its curve at minute
   * twenty (`alive20`), and every one of those that passed the minute-20 rule whether the minute-5 model picked it or not
   * (`rule20`), each from its own minute-20 cap.
   */
  private alive20 = { xs: [] as number[], grads: 0 };
  private rule20 = { xs: [] as number[], grads: 0 };
  private q: Record<"token" | "prior" | "early", StatementSync> | null = null;

  private readonly db: DatabaseSync;
  private readonly marksFile: string;
  private readonly radarFile: string | null;
  private readonly frozen: Frozen;

  constructor(db: DatabaseSync, marksFile: string, radarFile: string | null, frozen: Frozen = FROZEN) {
    this.db = db;
    this.marksFile = marksFile;
    this.radarFile = radarFile;
    this.frozen = frozen;
  }

  private stmts() {
    this.q ??= {
      token: this.db.prepare("select * from tokens where mint=?"),
      prior: this.db.prepare("select count(*) n, count(graduated_at) g from tokens where creator_id=? and created_at<?"),
      early: this.db.prepare("select wallet_id w from wallet_tokens where token_id=? and role=1"),
    };
    return this.q;
  }

  private token(mint: string) {
    return this.stmts().token.get(mint) as TokenRow | undefined;
  }

  /** The highest cap after a moment, and a clean graduation after it, as trial.js reads them. */
  private outcome(t: TokenRow, after: number, floor: number) {
    const later = t.cap_peak_at == null || t.cap_peak_at > after;
    const peak = later && t.cap_peak != null ? Math.max(t.cap_peak, floor) : floor;
    const graduated = t.graduated_at != null && t.graduated_at > after && (t.cap_peak ?? 0) >= CLEAN_GRAD_CAP;
    return { peak, graduated };
  }

  /** Reads the marks file from where it stopped; `pause` lets the worker breathe between chunks. */
  async update(now = Date.now(), pause: () => Promise<void> = async () => {}, chunk = 4 << 20): Promise<RadarRecord> {
    if (existsSync(this.marksFile)) {
      const fd = openSync(this.marksFile, "r");
      try {
        const size = fstatSync(fd).size;
        if (size < this.offset) (this.offset = 0), (this.rest = "");
        while (this.offset < size) {
          const len = Math.min(chunk, size - this.offset);
          const buf = Buffer.alloc(len);
          readSync(fd, buf, 0, len, this.offset);
          this.offset += len;
          const lines = (this.rest + buf.toString("utf8")).split("\n");
          this.rest = lines.pop()!;
          for (const l of lines) this.read(l);
          await pause();
        }
      } finally {
        closeSync(fd);
      }
    }
    this.open = this.findUndecided();
    this.grade(now);
    return this.build(now);
  }

  private read(line: string) {
    if (!line) return;
    const five = line.includes('"min":5,');
    if (!five && !line.includes('"min":20,')) return;
    let x: MarkRow;
    try {
      x = JSON.parse(line) as MarkRow;
    } catch {
      return;
    }
    if (x.min === 20) {
      if (x.createdAt > this.frozen.frozenAt && !this.m20.has(x.mint)) this.m20.set(x.mint, [x.at, x.createdAt, num(x.curveSol), num(x.creatorSoldPct), x.graduated ? 1 : 0]);
      return;
    }
    if (x.min !== 5 || x.graduated || x.createdAt <= this.frozen.frozenAt) return;
    this.pending.push({ mint: x.mint, at: x.at, createdAt: x.createdAt, x: slim(x) });
  }

  /** Readings 30 hours old are scored and graded once; picks keep being re-read so a late peak still counts. */
  private grade(now: number) {
    const s = this.stmts();
    const keep: Pending[] = [];
    for (const p of this.pending) {
      if (now - p.createdAt < GRADE_AFTER_MS) {
        keep.push(p);
        continue;
      }
      const t = this.token(p.mint);
      // Graded once: a minute-20 reading is kept only for a pick.
      const m20 = this.m20.get(p.mint);
      this.m20.delete(p.mint);
      if (!t || t.cap_peak == null || offCurve(t) || washed(p.x)) continue;
      const pr = s.prior.get(t.creator_id, t.created_at) as { n: number; g: number };
      const early = (s.early.all(t.id) as Array<{ w: number }>).map((o) => Number(o.w));
      const f = featuresOf(p.x, { prior: Number(pr.n), priorG: Number(pr.g), early });
      const o = this.outcome(t, p.createdAt + 5 * 60_000, f.c5);
      this.base.xs.push(r1(o.peak / f.c5));
      if (o.graduated) this.base.grads++;
      if (m20 && !m20[4] && !(m20[2] >= FULL_CURVE_SOL && m20[2] <= FULL_CURVE_SOL + 10)) {
        const c20 = curveCap(orNull(m20[2]));
        if (c20 > 0) {
          const o20 = this.outcome(t, m20[0], c20);
          const x = r1(o20.peak / c20);
          this.alive20.xs.push(x);
          if (o20.graduated) this.alive20.grads++;
          if (this.confirmOf(m20, f.c5)) {
            this.rule20.xs.push(x);
            if (o20.graduated) this.rule20.grads++;
          }
        }
      }
      const j = judge(f, this.frozen);
      if (j.tier && !this.picks.has(p.mint)) this.picks.set(p.mint, { mint: p.mint, at: p.at, c5: f.c5, peak: o.peak, graduated: o.graduated, tier: j.tier, conf: this.confirmOf(m20, f.c5) });
    }
    this.pending = keep;
    for (const [mint, g] of this.picks) {
      const t = this.token(g.mint);
      if (!t) continue;
      if (offCurve(t)) {
        this.picks.delete(mint);
        continue;
      }
      const o = this.outcome(t, g.at, g.c5);
      g.peak = Math.max(g.peak, o.peak);
      g.graduated ||= o.graduated;
      if (g.conf) {
        const c = this.outcome(t, g.conf.at, g.conf.c20);
        g.conf.peak = Math.max(g.conf.peak, c.peak);
        g.conf.graduated ||= c.graduated;
      }
    }
    for (const [mint, m] of this.m20) if (now - m[1] > KEEP_M20_MS) this.m20.delete(mint);
  }

  /** The minute-20 rule on a pick's own reading; null when it had no minute-20 reading or failed the rule. */
  private confirmOf(m: M20 | undefined, c5: number): Conf | null {
    // A coin graduated by minute twenty: the marks hold no pool reading for that moment, so the record does not confirm it.
    // A curve full by then is the same: its cap is the full-curve placeholder.
    if (!m || m[4] || (m[2] >= FULL_CURVE_SOL && m[2] <= FULL_CURVE_SOL + 10)) return null;
    const cap = curveCap(orNull(m[2]));
    if (!confirms(c5, { cap, graduated: false, devSold: orNull(m[3]) })) return null;
    return { at: m[0], c20: cap, peak: cap, graduated: false };
  }

  /** Lines of radar.jsonl, parsed; a missing file reads as none. */
  private radarLines(): Array<Record<string, unknown> & { mint: string }> {
    if (!this.radarFile || !existsSync(this.radarFile)) return [];
    const out: Array<Record<string, unknown> & { mint: string }> = [];
    for (const line of readFileSync(this.radarFile, "utf8").split("\n")) {
      if (!line) continue;
      try {
        out.push(JSON.parse(line));
      } catch {
        /* a torn line */
      }
    }
    return out;
  }

  /** Minute-20 marks of live candidates in radar.jsonl that have no stage line yet: the backfill on the main thread decides them. */
  undecided(): Mark20[] {
    return this.open;
  }

  private findUndecided(): Mark20[] {
    const open = new Set<string>();
    for (const x of this.radarLines()) {
      if (x.kind === "stage") open.delete(x.mint);
      else if (x.kind == null && typeof x.at === "number" && (x.stage ?? "candidate") === "candidate") open.add(x.mint);
    }
    const out: Mark20[] = [];
    for (const mint of open) {
      const m = this.m20.get(mint);
      // Graduated by minute twenty: the main thread cannot read that pool after the fact, so it is not sent.
      if (m && !m[4]) out.push({ mint, at: m[0], curveSol: orNull(m[2]), graduated: false, creatorSoldPct: orNull(m[3]) });
    }
    return out;
  }

  /** Live signals and their last outcome, a day old or more. */
  private live(now: number): Map<string, LiveRow> {
    const out = new Map<string, LiveRow>();
    for (const raw of this.radarLines()) {
      const x = raw as { kind?: string; mint: string; at?: number; capAtSignal?: number; symbol?: string; tier?: Tier | "rule"; peakCap?: number; stage?: string; capAt20?: number; graduated?: boolean; poolSol?: number | null };
      if (x.kind === "outcome") {
        const s = out.get(x.mint);
        if (s && typeof x.peakCap === "number") {
          s.peak = Math.max(s.peak, x.peakCap);
          if (s.conf) s.conf.peak = Math.max(s.conf.peak, x.peakCap);
        }
      } else if (x.kind === "stage") {
        const s = out.get(x.mint);
        if (!s) continue;
        // A confirmation counts only on a real minute-20 price: a graduated coin needs its pool read, and the
        // full-curve placeholder is no price. A later stage line (taken back, rejected) undoes it.
        const real = typeof x.capAt20 === "number" && x.capAt20 > 0 && (x.graduated ? typeof x.poolSol === "number" : x.capAt20 < curveCap(FULL_CURVE_SOL));
        s.conf = x.stage === "confirmed" && typeof x.at === "number" && real ? { at: x.at, c20: x.capAt20!, peak: x.capAt20!, graduated: false } : null;
      } else if (typeof x.at === "number" && typeof x.capAtSignal === "number" && x.tier && !out.has(x.mint)) {
        out.set(x.mint, { ruleOnly: x.tier === "rule", at: x.at, c5: x.capAtSignal, symbol: x.symbol ?? "", tier: x.tier as Tier, peak: x.capAtSignal, graduated: false, conf: null });
      }
    }
    for (const [mint, s] of out) {
      if (now - s.at < LIVE_SETTLED_MS) {
        out.delete(mint);
        continue;
      }
      const t = this.token(mint);
      if (t && offCurve(t)) {
        out.delete(mint);
        continue;
      }
      if (t) {
        const o = this.outcome(t, s.at, s.c5);
        s.peak = Math.max(s.peak, o.peak);
        s.graduated = o.graduated;
        if (s.conf) {
          const c = this.outcome(t, s.conf.at, s.conf.c20);
          s.conf.peak = Math.max(s.conf.peak, c.peak);
          s.conf.graduated = c.graduated;
        }
      }
    }
    return out;
  }

  build(now = Date.now()): RadarRecord {
    const live = this.live(now);
    const rows: RecordRow[] = [];
    for (const g of this.picks.values()) {
      const l = live.get(g.mint);
      const peak = Math.max(g.peak, l?.peak ?? 0);
      rows.push({ mint: g.mint, symbol: l?.symbol || this.token(g.mint)?.symbol || "", at: g.at, capAtSignal: r1(g.c5), peakCap: r1(peak), multiple: r1(peak / g.c5), graduated: g.graduated || Boolean(l?.graduated), tier: g.tier, live: Boolean(l) });
    }
    for (const [mint, l] of live) {
      // A rule-only coin is written to the live file only once it is confirmed at minute twenty, so as a minute-5 pick
      // it would count only the ones that rose: survivors. It stays in the confirmed record, from its minute-20 cap.
      if (this.picks.has(mint) || l.ruleOnly) continue;
      rows.push({ mint, symbol: l.symbol, at: l.at, capAtSignal: r1(l.c5), peakCap: r1(l.peak), multiple: r1(l.peak / Math.max(l.c5, 1e-9)), graduated: l.graduated, tier: l.tier, live: true });
    }
    const top = rows.filter((r) => r.multiple >= 3).sort((a, b) => b.multiple - a.multiple || b.at - a.at).slice(0, 20);
    // The confirmed record: the same picks through the minute-20 rule, from the minute-20 cap.
    const conf: RecordRow[] = [];
    const confRow = (mint: string, symbol: string, tier: Tier, c5: number, c: Conf, live: boolean): RecordRow => ({ mint, symbol, at: c.at, capAtSignal: r1(c.c20), capAt5: r1(c5), peakCap: r1(c.peak), multiple: r1(c.peak / Math.max(c.c20, 1e-9)), graduated: c.graduated, tier, live });
    for (const g of this.picks.values()) {
      const l = live.get(g.mint);
      const c = g.conf ?? l?.conf;
      if (!c) continue;
      const lc = l?.conf;
      const merged = lc && g.conf ? { ...c, peak: Math.max(c.peak, lc.peak), graduated: c.graduated || lc.graduated } : c;
      conf.push(confRow(g.mint, l?.symbol || this.token(g.mint)?.symbol || "", g.tier, g.c5, merged, Boolean(l)));
    }
    for (const [mint, l] of live) if (!this.picks.has(mint) && l.conf) conf.push(confRow(mint, l.symbol, l.tier, l.c5, l.conf, true));
    const days = (now - GRADE_AFTER_MS - this.frozen.frozenAt) / (24 * 3_600_000);
    return {
      builtAt: now,
      frozenAt: this.frozen.frozenAt,
      gradedAfterHours: GRADE_AFTER_MS / 3_600_000,
      top,
      picks: { ...rates(rows.map((r) => r.multiple), rows.filter((r) => r.graduated).length), strong: rows.filter((r) => r.tier === "strong").length, watch: rows.filter((r) => r.tier === "watch").length },
      base: rates(this.base.xs, this.base.grads),
      alive20: rates(this.alive20.xs, this.alive20.grads),
      rule20: rates(this.rule20.xs, this.rule20.grads),
      confirmed: {
        ...rates(conf.map((r) => r.multiple), conf.filter((r) => r.graduated).length),
        perDay: days >= 1 ? r1(conf.length / days) : null,
        top: conf.filter((r) => r.multiple >= 3).sort((a, b) => b.multiple - a.multiple || b.at - a.at).slice(0, 20),
      },
    };
  }
}


interface LiveRow {
  /** Written only once confirmed at minute twenty (the model passed it at minute five): no minute-5 pick. */
  ruleOnly: boolean;
  at: number;
  c5: number;
  symbol: string;
  tier: Tier;
  peak: number;
  graduated: boolean;
  conf: Conf | null;
}
