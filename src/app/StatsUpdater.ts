import type { Platform } from "./Bootstrap.js";
import type { TopicStore } from "../topics/TopicStore.js";
import type { NewsItem } from "../domain/models.js";
import { MastodonApi } from "../mastodon/MastodonApi.js";
import { Ranker } from "../pipeline/stages/Ranker.js";
import { OutletBaselineStore } from "../pipeline/OutletBaselineStore.js";
import { CooccurrenceStore } from "../topics/CooccurrenceStore.js";
import { TopicHierarchy } from "../topics/TopicHierarchy.js";
import { TopicScorer } from "../topics/TopicScorer.js";
import { getConfig } from "../config/Config.js";
import { createLogger } from "../util/log.js";

const log = createLogger("stats");

/**
 * Refreshes the interaction stats of tiles already on the wall — separate from,
 * and independent of, the pipeline that fetches *new* items. Given the current
 * tiles, it re-fetches each one's Fediverse status and re-scores it from the
 * live favourites/reblogs.
 *
 * It reads the rolling per-outlet baseline read-only (`getAll`) and never folds:
 * an item was sampled into the baseline once when first seen, so updating its
 * popularity here must not double-count. Topic scoring uses a single snapshot;
 * only the engagement-driven popularity changes.
 */
export class StatsUpdater {
  constructor(
    private readonly platform: Platform,
    private readonly topicStore: TopicStore,
    private readonly instance: string,
  ) {}

  /** Re-fetch each tile's status and return the items re-scored with fresh stats. */
  async update(existing: NewsItem[]): Promise<NewsItem[]> {
    if (existing.length === 0) return [];
    const api = new MastodonApi(this.platform.net, this.instance);
    const ranker = new Ranker(getConfig().ranking);
    const baselines = new OutletBaselineStore(this.platform.storage);
    const cooccurrence = new CooccurrenceStore(this.platform.storage);
    const hierarchy = new TopicHierarchy(this.topicStore, cooccurrence, getConfig().topics);
    const topicScorer = new TopicScorer(hierarchy, cooccurrence);

    const stats = await baselines.getAll();
    const topicScore = await topicScorer.snapshot();

    const updated = await Promise.all(
      existing.map(async (item) => {
        try {
          const status = await api.status(item.sourceStatusId);
          const engagement = {
            favourites: status.favouritesCount,
            reblogs: status.reblogsCount,
          };
          const popularity = ranker.popularity(
            stats[item.outletDomain] ?? { count: 0, mean: 0, m2: 0 },
            engagement,
          );
          const next: NewsItem = { ...item, engagement, popularity, score: 0 };
          next.score = ranker.score(next, topicScore);
          return next;
        } catch (err) {
          log.debug("status refetch failed; keeping tile", {
            id: item.sourceStatusId,
            err: String(err),
          });
          return item;
        }
      }),
    );
    log.info("stats updated", { tiles: updated.length });
    return updated;
  }
}
