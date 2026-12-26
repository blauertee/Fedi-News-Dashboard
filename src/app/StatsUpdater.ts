import type { Platform } from "./Bootstrap.js";
import type { TopicStore } from "../topics/TopicStore.js";
import type { NewsItem, MastodonStatus, Engagement, SharerStats } from "../domain/models.js";
import { RequestBudget } from "./RequestBudget.js";
import { MastodonApi } from "../mastodon/MastodonApi.js";
import { Ranker, byRank } from "../pipeline/stages/Ranker.js";
import { OutletBaselineStore, type BaselineSample } from "../pipeline/OutletBaselineStore.js";
import { CooccurrenceStore } from "../topics/CooccurrenceStore.js";
import { TopicHierarchy } from "../topics/TopicHierarchy.js";
import { TopicScorer, type TopicScoreFn } from "../topics/TopicScorer.js";
import { applyOutletLists } from "../pipeline/stages/StoryClassifier.js";
import { reactionsOf, isBoostedOnly, isWarned, sharerStats } from "../pipeline/sharers.js";
import { loadOutletLists } from "./OutletListStore.js";
import { SourceBook } from "../sources/SourceBook.js";
import { isGone, isRateLimited } from "../platform/net/NetErrors.js";
import { getConfig } from "../config/Config.js";
import { createLogger } from "../util/log.js";
import { debug } from "../util/debug.js";

const log = createLogger("stats");

export interface StatsUpdateOptions {
  /** The tick's shared request allowance (default: a fresh full budget). */
  budget?: RequestBudget;
  /**
   * URLs on the page — refreshed first. Defaults to the top
   * `refresh.statsUpdater.topItems` items by rank, so a headless
   * caller (the extension background, `BackgroundRefresher`) gets the same priority.
   */
  visibleUrls?: Set<string>;
}

/** One sharer status queued for a re-fetch. */
interface Stale {
  item: NewsItem;
  id: string;
  staleness: number;
  tier: number;
  rank: number;
}

/**
 * The **sole** updater of stories already in the pool — independent of the pipeline
 * that fetches new items. For each story it keeps per-sharer interaction counts
 * (`sharers`), sums them into `engagement`, and re-scores it.
 *
 * Counts come from two sources:
 *
 *  1. **Free** — the statuses this tick's timeline fetch returned for the URL
 *     (`knownStatuses`): new sharers and boosts of known posts arrive with
 *     fresh counts at no extra cost.
 *  2. **Budgeted** — individual re-fetches (`GET /api/v1/statuses/:id`) of the
 *     *stalest* stored sharers, at most `budget.remaining` per tick. Visible
 *     stories get first call on up to `visibleShare` of it; the rest rotates
 *     through the reserve, stalest first, so over consecutive ticks every sharer
 *     gets refreshed while no tick exceeds its request allowance. "Stale" is
 *     relative to the post's age (`staleness`): the pool holds a day and a half
 *     of stories, and counts move in a story's first hours. A 429 / closed rate-limit window stops the tick's re-fetches
 *     at once.
 *
 * Only a definite "gone" (HTTP 404/410) drops a sharer; transient failures keep
 * its last counts. Each item whose counts changed has its buffered baseline
 * sample **overwritten** with the new log-engagement (never a second insert, so
 * no double-count; aged-out samples are left alone — docs/SCORING.md §1). Every
 * item is then re-scored (popularity against the updated baseline, interest
 * against the current topic tree), including those not re-fetched this tick.
 */
export class StatsUpdater {
  constructor(
    private readonly platform: Platform,
    private readonly topicStore: TopicStore,
    private readonly instance: string,
  ) {}

  /**
   * Re-score existing stories. `knownStatuses` maps canonical URL → the statuses
   * the timeline fetch just returned for it (fresh counts, may include new sharers).
   */
  async update(
    existing: NewsItem[],
    knownStatuses: Map<string, MastodonStatus[]>,
    opts: StatsUpdateOptions = {},
  ): Promise<NewsItem[]> {
    if (existing.length === 0) return [];
    const budget = opts.budget ?? new RequestBudget(getConfig().refresh.statsUpdater.requestBudget);
    const api = new MastodonApi(this.platform.net, this.instance);
    const ranker = new Ranker(getConfig().ranking);
    const baselines = new OutletBaselineStore(this.platform.storage);
    const now = Date.now();

    // Working copies of each item's sharer table; `changed` marks items whose
    // counts moved this tick (and so get a fresh baseline sample).
    const sharers = new Map<string, Record<string, SharerStats>>();
    const changed = new Set<string>();
    const freshIds = new Set<string>();
    for (const item of existing) {
      const table: Record<string, SharerStats> = { ...item.sharers };
      for (const s of knownStatuses.get(item.canonicalUrl) ?? []) {
        table[s.id] = sharerStats(s, now, table[s.id]);
        freshIds.add(s.id);
        changed.add(item.canonicalUrl);
      }
      sharers.set(item.canonicalUrl, table);
    }

    // Budgeted re-fetch of the stalest sharers, visible stories first.
    const queue = this.staleQueue(existing, sharers, freshIds, now, opts.visibleUrls);
    const batch = pick(queue, budget.take(queue.length));
    let limited = false;
    let refetched = 0;
    let dropped = 0;
    await Promise.all(
      batch.map(async ({ item, id }) => {
        if (limited) return;
        try {
          const s = await api.status(id);
          const table = sharers.get(item.canonicalUrl)!;
          // Asked for by its id, a post doesn't tell how it got here: only its counts are news.
          table[id] = { ...table[id], favourites: s.favouritesCount, reblogs: s.reblogsCount, at: now, acct: s.account.acct };
          changed.add(item.canonicalUrl);
          refetched++;
        } catch (err) {
          if (isRateLimited(err)) {
            limited = true;
            budget.exhaust();
          } else if (isGone(err)) {
            const table = sharers.get(item.canonicalUrl)!;
            if (Object.keys(table).length > 1) {
              delete table[id];
              changed.add(item.canonicalUrl);
              dropped++;
            } else {
              // Keep the last sharer even if deleted (the story stays as it was),
              // but send it to the back of the rotation.
              table[id] = { ...table[id]!, at: now };
              changed.add(item.canonicalUrl);
            }
          }
          // Anything else is transient: keep the last observed counts.
        }
      }),
    );

    // Rebuild each changed item from its sharer table.
    const next = existing.map((item) => {
      if (!changed.has(item.canonicalUrl)) return { ...item };
      const table = sharers.get(item.canonicalUrl)!;
      return { ...item, sharers: table, engagement: sum(table) };
    });

    // Overwrite each changed item's buffered sample with its matured
    // log-engagement, so the baseline it is re-scored against reflects the same
    // items (docs/SCORING.md §1). Aged-out samples are ignored by `record`.
    const samples: BaselineSample[] = next
      .filter((n) => changed.has(n.canonicalUrl))
      .map((n) => ({
        domain: n.outletDomain,
        url: n.canonicalUrl,
        value: ranker.logEngagement(reactionsOf(n)),
      }));
    const snapshot = await baselines.record(samples, { insertNew: false });

    // Re-score everything against the updated baseline + current topic tree.
    const topicScore = await this.topicScorer().snapshot();
    const [lists, book] = await Promise.all([loadOutletLists(this.platform.storage), SourceBook.open(this.platform.storage)]);
    for (const n of next) {
      // Now shared by somebody the user follows: no longer "via" a hashtag.
      if (n.viaTag && knownStatuses.get(n.canonicalUrl)?.some((s) => !s.viaTag)) delete n.viaTag;
      // A warning that comes later counts too, unless a followed account posted it without one.
      if (isBoostedOnly(n) && knownStatuses.get(n.canonicalUrl)?.some(isWarned)) n.sensitive = true;
      applyOutletLists(n, lists, book);
      n.popularity = ranker.popularity(snapshot, n.outletDomain, reactionsOf(n));
      ranker.applyScore(n, topicScore);
    }

    const summary = {
      stories: next.length,
      queued: queue.length,
      requests: batch.length,
      refetched,
      dropped,
      rateLimited: limited,
      fromTimeline: freshIds.size,
    };
    log.info("stats updated", summary);
    debug.sample("refresh", { stage: "stats", ...summary });
    return next;
  }

  /**
   * Score `items` by the interests as they are now, their popularity as it is: what the
   * user has just said holds for the next edition, not only after the next refresh. In
   * place; no request, nothing stored. Returns what it scored by.
   */
  async rescore(items: readonly NewsItem[]): Promise<TopicScoreFn> {
    const topicScore = await this.topicScorer().snapshot(new Set(items.flatMap((i) => i.topics)));
    const ranker = new Ranker(getConfig().ranking);
    for (const item of items) ranker.applyScore(item, topicScore);
    return topicScore;
  }

  private topicScorer(): TopicScorer {
    const cooccurrence = new CooccurrenceStore(this.platform.storage);
    return new TopicScorer(new TopicHierarchy(this.topicStore, cooccurrence, getConfig().topics), cooccurrence);
  }

  /**
   * Every stored sharer not refreshed for free this tick, in refresh priority:
   * visible stories (tier 0) before the reserve (tier 1); within a tier the
   * stalest first, ties broken by item rank.
   */
  private staleQueue(
    items: NewsItem[],
    sharers: Map<string, Record<string, SharerStats>>,
    freshIds: Set<string>,
    now: number,
    visibleUrls?: Set<string>,
  ): Stale[] {
    const ranked = [...items].sort(byRank);
    const rankOf = new Map(ranked.map((it, i) => [it.canonicalUrl, i]));
    const visible =
      visibleUrls ??
      new Set(ranked.slice(0, getConfig().refresh.statsUpdater.topItems).map((it) => it.canonicalUrl));
    const queue: Stale[] = [];
    for (const item of items) {
      const tier = visible.has(item.canonicalUrl) ? 0 : 1;
      const rank = rankOf.get(item.canonicalUrl) ?? 0;
      const posted = Date.parse(item.sourcePostCreatedAt);
      for (const [id, stats] of Object.entries(sharers.get(item.canonicalUrl) ?? {})) {
        if (freshIds.has(id)) continue;
        queue.push({ item, id, staleness: staleness(posted, stats.at, now), tier, rank });
      }
    }
    queue.sort((a, b) => a.tier - b.tier || b.staleness - a.staleness || a.rank - b.rank);
    return queue;
  }
}

/**
 * How much a post's counts have probably moved since they were read: the time
 * since then relative to the post's age at the time. Favourites and boosts come
 * in roughly with the logarithm of a post's age, so ten minutes matter a lot to
 * a post read at five minutes old and nothing to yesterday's. It keeps growing
 * for every entry, so everything has its turn; among posts of one age it is
 * simply "least recently read first".
 */
export function staleness(postedAt: number, readAt: number, now: number): number {
  const { minPostAgeMs } = getConfig().refresh.statsUpdater;
  const ageWhenRead = Number.isFinite(postedAt) ? readAt - postedAt : 0;
  return (now - readAt) / Math.max(ageWhenRead, minPostAgeMs, 1);
}

/**
 * Choose `n` entries from the priority-sorted queue: visible stories (tier 0) get
 * up to `refresh.statsUpdater.visibleShare` of the slots, the reserve the rest,
 * and either side's unused slots go to the other. The reserve therefore always
 * advances (no starvation when the visible stories alone exceed the budget),
 * while a budget that covers every visible sharer still refreshes all of them
 * each tick.
 */
function pick(queue: Stale[], n: number): Stale[] {
  const visible = queue.filter((s) => s.tier === 0);
  const reserve = queue.filter((s) => s.tier !== 0);
  let visibleSlots = Math.ceil(n * getConfig().refresh.statsUpdater.visibleShare);
  if (reserve.length > 0 && n >= 2) visibleSlots = Math.min(visibleSlots, n - 1);
  const v = Math.min(visible.length, visibleSlots);
  const r = Math.min(reserve.length, n - v);
  const extra = Math.min(visible.length - v, n - v - r);
  return [...visible.slice(0, v + extra), ...reserve.slice(0, r)];
}

function sum(table: Record<string, SharerStats>): Engagement {
  let favourites = 0;
  let reblogs = 0;
  for (const s of Object.values(table)) {
    favourites += s.favourites;
    reblogs += s.reblogs;
  }
  return { favourites, reblogs };
}
