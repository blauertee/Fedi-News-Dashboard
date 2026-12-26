import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import type { TopicId } from "../domain/taxonomy.js";
import { getConfig } from "../config/Config.js";
import { breath } from "../util/breath.js";
import { createLogger } from "../util/log.js";
import { emptyData, fade, pairKey, pairOf, type CoData } from "./tagStatistics.js";

export type { CoData } from "./tagStatistics.js";

const log = createLogger("cooccurrence");

const KEY = "cooccurrence";
/** Bump when the CoData shape changes (see AGENTS.md). Rev 2: counts per outlet, spellings, the fading day.
 *  Rev 3: without the pairs. Rev 4: hashtags. */
const REVISION = 4;
/** The pairs (`CoData.co`), more than half of it all: two records are read in two shorter steps. */
const PAIRS_KEY = "cooccurrencePairs";
const PAIRS_REVISION = 1;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Where an item's topics come from; both optional (a post without its page names no outlet's habits). */
export interface Observation {
  /** The outlet that tagged the story, and the language of its page. */
  outlet?: string;
  language?: string | null;
  /** How each topic was written there. */
  spelled?: Record<TopicId, string>;
  /** The post's hashtags for each topic, as the server names them. */
  hashtags?: Record<TopicId, string[]>;
  /**
   * Topics nobody tagged it with: its headline names them (`TopicSpotter`). They count
   * as topics of the story, but no outlet is noted for them: which outlets *tag* with a
   * topic is what tells a followable hashtag from a habit (hashtags/specificity).
   */
  read?: TopicId[];
}

/**
 * Accumulates the raw statistics about topics (`tagStatistics.ts`):
 *
 *   - `df(t)`     — document frequency: how many items carry topic `t`,
 *   - `co(a, b)`  — how many items carry both `a` and `b`,
 *   - `N`         — total items observed,
 *   - the same per outlet, and how each topic was written.
 *
 * **Batched.** `observe` only adds the item's counts to an in-memory delta;
 * `flush` folds the delta into the stored blob in *one* read-modify-write (the
 * pipeline flushes once per run, and a debounce of
 * `cooccurrence.flushDebounceMs` catches any stragglers). Reads (`snapshot`,
 * `df`, …) see stored + pending, so a recompute right after observing — before
 * a flush — gives exactly the counts a per-item write would have given.
 *
 * **Bounded, twice.** The counts fade (`topics.statistics.halfLifeDays`), so a
 * topic nobody writes about disappears by itself. And on flush, if `df` holds
 * more than `cooccurrence.maxTags` tags (or `co` more than `maxPairs` pairs),
 * the rarest entries — oldest first among equals — are dropped down to
 * `pruneToFraction` of the cap, along with every pair that mentions a dropped
 * tag. Neither touches what is acted on: topics and boosts need
 * `MIN_TAG_DF` items. `N` is not reduced by pruning (idf of the surviving tags
 * is unchanged).
 *
 * Bulky and fully recomputable, so it lives in the CACHE tier (never exported).
 * Flushes are serialized so overlapping flushes don't lose updates.
 *
 * **Read once a run.** Reading the counts back (a megabyte of small objects) is the
 * longest thing a refresh does in one go. A run of the pipeline is their only
 * writer (it holds `REFRESH_LOCK`) and asks for them half a dozen times: with
 * `forOneRun` what was read stays in memory, and only this object changes it. A
 * store that lives longer must read anew each time. Either way the reading is a task
 * of its own, so that the page can react before the work on them starts.
 */
export class CooccurrenceStore {
  private chain: Promise<void> = Promise.resolve();
  private pending: CoData = emptyData();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly kept: { data: CoData | null } | null;

  constructor(
    private readonly storage: StorageFacade,
    private readonly now: () => number = Date.now,
    { forOneRun = false }: { forOneRun?: boolean } = {},
  ) {
    this.kept = forOneRun ? { data: null } : null;
  }

  /** Fold one item's topic set into the (buffered) counts. */
  async observe(topics: TopicId[], seen: Observation = {}): Promise<void> {
    const uniq = [...new Set(topics)].filter(Boolean);
    if (uniq.length === 0 && !seen.read?.length) return;
    addItem(this.pending, uniq, seen);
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
      await this.save(data);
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
   * recompute and the scorer's idf snapshot. To be looked at at once: a store for
   * one run goes on counting in them. Looking up `co(a, b)` uses the
   * same unordered key scheme as `cooccurrence` (see `pairKeyFor`).
   */
  async snapshot(): Promise<CoData> {
    if (this.kept) {
      await this.flush();
      return this.serialize(() => this.load());
    }
    // Wait for an in-flight flush so its delta isn't missed in between.
    await this.chain;
    const data = await this.load();
    merge(data, this.pending);
    return data;
  }

  /**
   * Count stories under the topic `idFor` names for the id they were counted
   * under — a tag the dictionary has come to know joins its topic. Writes only
   * if something moves.
   */
  async regroup(idFor: (id: TopicId) => TopicId): Promise<void> {
    await this.flush();
    await this.serialize(async () => {
      const data = await this.load();
      if (!Object.keys(data.df).some((id) => idFor(id) !== id)) return;
      await this.save(regrouped(data, idFor));
    });
  }

  /** The unordered key under which `co(a, b)` is stored in a snapshot. */
  static pairKeyFor(a: TopicId, b: TopicId): string {
    return pairKey(a, b);
  }

  /** The two topics of a snapshot's pair key (inverse of `pairKeyFor`). */
  static pairOf(key: string): [TopicId, TopicId] {
    return pairOf(key);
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

  /** The stored counts, faded to today. */
  private async load(): Promise<CoData> {
    if (this.kept?.data) return this.kept.data;
    const counts = await this.storage.get<Omit<CoData, "co">>("CACHE", KEY, REVISION);
    await breath();
    const co = counts && (await this.storage.get<CoData["co"]>("CACHE", PAIRS_KEY, PAIRS_REVISION));
    await breath();
    const data: CoData = counts ? { ...counts, co: co ?? {} } : emptyData();
    fade(data, Math.floor(this.now() / DAY_MS), getConfig().topics.statistics);
    if (this.kept) this.kept.data = data;
    return data;
  }

  private async save(data: CoData): Promise<void> {
    if (this.kept) this.kept.data = data;
    const { co, ...counts } = data;
    await this.storage.set("CACHE", PAIRS_KEY, co, PAIRS_REVISION);
    await this.storage.set("CACHE", KEY, counts, REVISION);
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

/** `hasOwn`, because a spelling may be any text — also "valueOf", which every object has. */
function add(counts: Record<string, number>, key: string, by: number): void {
  counts[key] = (Object.hasOwn(counts, key) ? counts[key]! : 0) + by;
}

/** One item's contribution: n+1, df+1 per topic, co+1 per unordered pair, and the outlet's own counts of what it tagged. */
function addItem(data: CoData, tagged: TopicId[], { outlet, language, spelled, hashtags, read = [] }: Observation): void {
  const uniq = [...new Set([...tagged, ...read])];
  data.n += 1;
  if (outlet && tagged.length > 0) {
    add(data.outlets, outlet, 1);
    if (language) data.languages[outlet] = language;
  }
  for (const t of uniq) add(data.df, t, 1);
  for (const t of tagged) {
    if (outlet) add((data.by[t] ??= {}), outlet, 1);
    const spelling = spelled?.[t];
    if (spelling) add((data.spelled[t] ??= {}), spelling, 1);
    for (const tag of hashtags?.[t] ?? []) add((data.hashtags[t] ??= {}), tag, 1);
  }
  for (let i = 0; i < uniq.length; i++) {
    for (let j = i + 1; j < uniq.length; j++) add(data.co, pairKey(uniq[i]!, uniq[j]!), 1);
  }
}

/** Add `delta`'s counts into `data` (counts are additive, so batching is exact). */
function merge(data: CoData, delta: CoData): void {
  data.n += delta.n;
  Object.assign(data.languages, delta.languages);
  for (const part of ["df", "co", "outlets"] as const) {
    for (const [k, c] of Object.entries(delta[part])) add(data[part], k, c);
  }
  for (const part of ["by", "spelled", "hashtags"] as const) {
    for (const [t, counts] of Object.entries(delta[part])) {
      const into = (data[part][t] ??= {});
      for (const [k, c] of Object.entries(counts)) add(into, k, c);
    }
  }
}

/** The counts with ids renamed; stories that carried two ids of what is now one topic count once. */
function regrouped(data: CoData, idFor: (id: TopicId) => TopicId): CoData {
  const out: CoData = { ...emptyData(), n: data.n, outlets: data.outlets, languages: data.languages, day: data.day };
  for (const [id, c] of Object.entries(data.df)) add(out.df, idFor(id), c);
  for (const [key, c] of Object.entries(data.co)) {
    const [a, b] = pairOf(key).map(idFor) as [TopicId, TopicId];
    if (a === b) out.df[a] = Math.max(0, out.df[a]! - c);
    else add(out.co, pairKey(a, b), c);
  }
  for (const part of ["by", "spelled", "hashtags"] as const) {
    for (const [id, counts] of Object.entries(data[part])) {
      const into = (out[part][idFor(id)] ??= {});
      for (const [k, c] of Object.entries(counts)) add(into, k, c);
    }
  }
  return out;
}

/**
 * Enforce the caps in place. Entries are ranked by count, ties broken by
 * recency of first sight (object insertion order: later = newer), and the
 * lowest-ranked are dropped down to `pruneToFraction` of the cap.
 */
function prune(data: CoData): void {
  const { maxTags, maxPairs, pruneToFraction, maxSpellings } = getConfig().cooccurrence;
  const tagCount = Object.keys(data.df).length;
  if (tagCount > maxTags) {
    const keep = survivors(data.df, Math.floor(maxTags * pruneToFraction));
    data.df = only(data.df, (t) => keep.has(t));
    data.by = only(data.by, (t) => keep.has(t));
    data.spelled = only(data.spelled, (t) => keep.has(t));
    data.hashtags = only(data.hashtags, (t) => keep.has(t));
    data.co = only(data.co, (k) => pairOf(k).every((t) => keep.has(t)));
    log.info("pruned rare tags", { before: tagCount, after: keep.size });
  }
  const pairCount = Object.keys(data.co).length;
  if (pairCount > maxPairs) {
    const keep = survivors(data.co, Math.floor(maxPairs * pruneToFraction));
    data.co = only(data.co, (k) => keep.has(k));
    log.info("pruned rare pairs", { before: pairCount, after: keep.size });
  }
  for (const written of [data.spelled, data.hashtags]) {
    for (const [t, counts] of Object.entries(written)) {
      if (Object.keys(counts).length <= maxSpellings) continue;
      const keep = survivors(counts, maxSpellings);
      written[t] = only(counts, (s) => keep.has(s));
    }
  }
}

function only<T>(entries: Record<string, T>, keep: (key: string) => boolean): Record<string, T> {
  const out: Record<string, T> = {};
  for (const [k, v] of Object.entries(entries)) if (keep(k)) out[k] = v;
  return out;
}

/** The `limit` keys with the highest counts; among equal counts, the newest win. */
function survivors(counts: Record<string, number>, limit: number): Set<string> {
  const ranked = Object.entries(counts).map(([k, c], i) => ({ k, c, i }));
  ranked.sort((x, y) => y.c - x.c || y.i - x.i);
  return new Set(ranked.slice(0, Math.max(0, limit)).map((e) => e.k));
}
