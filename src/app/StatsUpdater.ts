import type { Platform } from "./Bootstrap.js";
import type { TopicStore } from "../topics/TopicStore.js";
import type { NewsItem, MastodonStatus, Engagement } from "../domain/models.js";
import { MastodonApi } from "../mastodon/MastodonApi.js";
import { Ranker } from "../pipeline/stages/Ranker.js";
import { OutletBaselineStore, type BaselineSample } from "../pipeline/OutletBaselineStore.js";
import { CooccurrenceStore } from "../topics/CooccurrenceStore.js";
import { TopicHierarchy } from "../topics/TopicHierarchy.js";
import { TopicScorer } from "../topics/TopicScorer.js";
import { getConfig } from "../config/Config.js";
import { createLogger } from "../util/log.js";

const log = createLogger("stats");

/**
 * The **sole** updater of tiles already on the wall — independent of the pipeline
 * that fetches new items. For each tile it sums engagement across all of the
 * article's sharer statuses (`sourceStatusIds`) and re-scores it.
 *
 * Counts come from two sources so we don't fetch the same status twice: the
 * statuses the timeline fetch already returned for that URL (passed in as
 * `knownStatuses`), plus an individual re-fetch of only the tile's stored ids
 * that were NOT in the timeline batch. New sharer ids seen in the timeline are
 * appended; ids that 404 (deleted) are dropped.
 *
 * Each item's buffered baseline sample is **overwritten** with its matured
 * log-engagement (never a second insert), so the outlet baseline reflects the
 * same items it re-scores against without double-counting; samples that have
 * aged out of the window are left untouched (docs/SCORING.md §1).
 */
export class StatsUpdater {
  constructor(
    private readonly platform: Platform,
    private readonly topicStore: TopicStore,
    private readonly instance: string,
  ) {}

  /**
   * Re-score existing tiles. `knownStatuses` maps canonical URL → the statuses
   * the timeline fetch just returned for it (fresh counts, may include new sharers).
   */
  async update(
    existing: NewsItem[],
    knownStatuses: Map<string, MastodonStatus[]>,
  ): Promise<NewsItem[]> {
    if (existing.length === 0) return [];
    const api = new MastodonApi(this.platform.net, this.instance);
    const ranker = new Ranker(getConfig().ranking);
    const baselines = new OutletBaselineStore(this.platform.storage);
    const cooccurrence = new CooccurrenceStore(this.platform.storage);
    const hierarchy = new TopicHierarchy(this.topicStore, cooccurrence, getConfig().topics);
    const topicScorer = new TopicScorer(hierarchy, cooccurrence);

    const topicScore = await topicScorer.snapshot();

    // Pass 1 — refresh each tile's engagement from its sharer statuses. Items
    // whose statuses are all unreachable pass through unchanged (no sample).
    const refreshed = await Promise.all(
      existing.map(async (item) => {
        const fromTimeline = knownStatuses.get(item.canonicalUrl) ?? [];
        const timelineIds = new Set(fromTimeline.map((s) => s.id));

        // Re-fetch only the gaps: stored ids the timeline didn't already give us.
        const gapIds = item.sourceStatusIds.filter((id) => !timelineIds.has(id));
        const refetched = await Promise.all(
          gapIds.map((id) => api.status(id).catch(() => null)),
        );

        const all = [...fromTimeline, ...refetched.filter((s): s is MastodonStatus => s !== null)];
        if (all.length === 0) return { item, next: null as NewsItem | null };

        // De-dupe by status id before summing: boosts of the same post resolve to
        // the same original, and pagination can repeat a status, so the same id
        // can appear several times in this fetch — count it once.
        const byId = new Map<string, MastodonStatus>();
        for (const s of all) byId.set(s.id, s);

        const engagement = [...byId.values()].reduce<Engagement>(
          (sum, s) => ({
            favourites: sum.favourites + s.favouritesCount,
            reblogs: sum.reblogs + s.reblogsCount,
          }),
          { favourites: 0, reblogs: 0 },
        );
        const next: NewsItem = {
          ...item,
          engagement,
          // Surviving ids: appends new sharers, drops any that 404'd.
          sourceStatusIds: [...byId.keys()],
        };
        return { item, next };
      }),
    );

    // Overwrite each refreshed item's buffered sample with its matured
    // log-engagement, so the baseline it is re-scored against reflects the same
    // items (docs/SCORING.md §1). Aged-out samples are ignored by `record`.
    const samples: BaselineSample[] = [];
    for (const { next } of refreshed) {
      if (next) {
        samples.push({
          domain: next.outletDomain,
          url: next.canonicalUrl,
          value: ranker.logEngagement(next.engagement),
        });
      }
    }
    const snapshot = await baselines.record(samples, { insertNew: false });

    // Pass 2 — re-score against the freshly-updated baseline.
    const updated = refreshed.map(({ item, next }) => {
      if (!next) return item; // nothing reachable — keep as-is
      next.popularity = ranker.popularity(snapshot, next.outletDomain, next.engagement);
      ranker.applyScore(next, topicScore);
      return next;
    });
    log.info("stats updated", { tiles: updated.length });
    return updated;
  }
}
