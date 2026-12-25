import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import type { TopicId } from "../domain/taxonomy.js";
import { getConfig } from "../config/Config.js";
import { createLogger } from "../util/log.js";

const log = createLogger("cooccurrence");

const KEY = "cooccurrence";
/** Bump when the CoData shape changes (see AGENTS.md). */
const REVISION = 1;

export interface CoData {
  /** Total items observed (the `N` for idf and conditional probabilities). */
  n: number;
  /** df(t): items carrying topic t. */
  df: Record<TopicId, number>;
  /** co(a,b): items carrying both, keyed by the unordered pair. */
  co: Record<string, number>;
}

/**
 * Accumulates the raw statistics the topic hierarchy is derived from:
 *
 *   - `df(t)`      — document frequency: how many items carry topic `t`.
 *   - `co(a, b)`   — how many items carry both `a` and `b`.
 *   - `N`          — total items observed.
 *
 * **Batched.** `observe` only adds the item's counts to an in-memory delta;
 * `flush` folds the delta into the stored blob in *one* read-modify-write (the
 * pipeline flushes once per run, and a debounce of
 * `cooccurrence.flushDebounceMs` catches any stragglers). Reads (`snapshot`,
 * `df`, …) see stored + pending, so a recompute right after observing — before
 * a flush — gives exactly the counts the old per-item write gave.
 *
 * **Bounded.** On flush, if `df` holds more than `cooccurrence.maxTags` tags (or
 * `co` more than `maxPairs` pairs), the rarest entries — oldest first among
 * equals — are dropped down to `pruneToFraction` of the cap, along with every
 * pair that mentions a dropped tag. This never touches what the hierarchy or
 * scorer act on in practice: subsumption needs `co(A,C) ≥ SUBSUMPTION_MIN·df(C)`
 * with `df(C) ≥ MIN_TAG_DF`, and the boost ignores tags under `MIN_TAG_DF`, so
 * the long tail of one-off tags and pairs that gets pruned is exactly the part
 * that can't move a score. `N` is never reduced (idf of surviving tags is
 * unchanged).
 *
 * Bulky and fully recomputable, so it lives in the CACHE tier (never exported).
 * Flushes are serialized so overlapping flushes don't lose updates.
 */
export class CooccurrenceStore {
  private chain: Promise<void> = Promise.resolve();
  private pending: CoData = emptyData();
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly storage: StorageFacade) {}

  /** Fold one item's normalized topic set into the (buffered) counts. */
  async observe(topics: TopicId[]): Promise<void> {
    const uniq = [...new Set(topics)].filter(Boolean);
    if (uniq.length === 0) return;
    addItem(this.pending, uniq);
    this.scheduleFlush();
  }

  /** Write buffered counts to storage (one read-modify-write), pruning if over the caps. */
  async flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    await this.serialize(async () => {
      const delta = this.pending;
      if (delta.n === 0) return;
      this.pending = emptyData(); // observations during the write join the next batch
      const data = await this.load();
      merge(data, delta);
      prune(data);
      await this.storage.set("CACHE", KEY, data, REVISION);
    });
  }

  /** Total items observed. */
  async total(): Promise<number> {
    return (await this.snapshot()).n;
  }

  /** Document frequency for a topic. */
  async df(topic: TopicId): Promise<number> {
    return (await this.snapshot()).df[topic] ?? 0;
  }

  /** Joint count of two topics co-occurring on the same item. */
  async cooccurrence(a: TopicId, b: TopicId): Promise<number> {
    return (await this.snapshot()).co[pairKey(a, b)] ?? 0;
  }

  /**
   * The full counts in one read (stored + not-yet-flushed), for the batch
   * hierarchy recompute and the scorer's idf snapshot. Looking up `co(a, b)`
   * uses the same unordered key scheme as `cooccurrence` (see `pairKeyFor`).
   */
  async snapshot(): Promise<CoData> {
    // Wait for an in-flight flush so its delta isn't missed in between.
    await this.chain;
    const data = await this.load();
    merge(data, this.pending);
    return data;
  }

  /** The unordered key under which `co(a, b)` is stored in a snapshot. */
  static pairKeyFor(a: TopicId, b: TopicId): string {
    return pairKey(a, b);
  }

  /** The two topics of a snapshot's pair key (inverse of `pairKeyFor`). */
  static pairOf(key: string): [TopicId, TopicId] {
    const [a = "", b = ""] = key.split("\u0000");
    return [a, b];
  }

  private scheduleFlush(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush().catch((err) => log.warn("co-occurrence flush failed", err));
    }, getConfig().cooccurrence.flushDebounceMs);
    // Node (tests): a pending safety-net flush must not keep the process alive.
    (this.timer as unknown as { unref?: () => void }).unref?.();
  }

  private async load(): Promise<CoData> {
    return (await this.storage.get<CoData>("CACHE", KEY, REVISION)) ?? emptyData();
  }

  private serialize<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
}

function emptyData(): CoData {
  return { n: 0, df: {}, co: {} };
}

/** One item's contribution: n+1, df+1 per topic, co+1 per unordered pair. */
function addItem(data: CoData, uniq: TopicId[]): void {
  data.n += 1;
  for (const t of uniq) data.df[t] = (data.df[t] ?? 0) + 1;
  for (let i = 0; i < uniq.length; i++) {
    for (let j = i + 1; j < uniq.length; j++) {
      const key = pairKey(uniq[i]!, uniq[j]!);
      data.co[key] = (data.co[key] ?? 0) + 1;
    }
  }
}

/** Add `delta`'s counts into `data` (counts are additive, so batching is exact). */
function merge(data: CoData, delta: CoData): void {
  data.n += delta.n;
  for (const [t, c] of Object.entries(delta.df)) data.df[t] = (data.df[t] ?? 0) + c;
  for (const [k, c] of Object.entries(delta.co)) data.co[k] = (data.co[k] ?? 0) + c;
}

/**
 * Enforce the caps in place. Entries are ranked by count, ties broken by
 * recency of first sight (object insertion order: later = newer), and the
 * lowest-ranked are dropped down to `pruneToFraction` of the cap.
 */
function prune(data: CoData): void {
  const { maxTags, maxPairs, pruneToFraction } = getConfig().cooccurrence;
  const tagCount = Object.keys(data.df).length;
  if (tagCount > maxTags) {
    const keep = survivors(data.df, Math.floor(maxTags * pruneToFraction));
    const df: Record<TopicId, number> = {};
    for (const [t, c] of Object.entries(data.df)) if (keep.has(t)) df[t] = c;
    const co: Record<string, number> = {};
    for (const [k, c] of Object.entries(data.co)) {
      const [a, b] = CooccurrenceStore.pairOf(k);
      if (keep.has(a) && keep.has(b)) co[k] = c;
    }
    log.info("pruned rare tags", { before: tagCount, after: keep.size });
    data.df = df;
    data.co = co;
  }
  const pairCount = Object.keys(data.co).length;
  if (pairCount > maxPairs) {
    const keep = survivors(data.co, Math.floor(maxPairs * pruneToFraction));
    const co: Record<string, number> = {};
    for (const [k, c] of Object.entries(data.co)) if (keep.has(k)) co[k] = c;
    log.info("pruned rare pairs", { before: pairCount, after: keep.size });
    data.co = co;
  }
}

/** The `limit` keys with the highest counts; among equal counts, the newest win. */
function survivors(counts: Record<string, number>, limit: number): Set<string> {
  const ranked = Object.entries(counts).map(([k, c], i) => ({ k, c, i }));
  ranked.sort((x, y) => y.c - x.c || y.i - x.i);
  return new Set(ranked.slice(0, Math.max(0, limit)).map((e) => e.k));
}

function pairKey(a: TopicId, b: TopicId): string {
  return a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`;
}
