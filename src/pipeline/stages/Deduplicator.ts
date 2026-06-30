import type { Engagement, MastodonStatus } from "../../domain/models.js";
import { canonicalUrl } from "../../util/url.js";

/**
 * Pipeline stage 2. Collapses statuses that resolve to the same article and
 * aggregates engagement across every sharer, keyed by canonical URL. Each
 * distinct status id is counted once — boosts of the same post resolve to the
 * same original (see `TimelineSource.resolveAnnounce`), and pagination can
 * repeat a status, so without this guard a post's counts would be added twice.
 */
export class Deduplicator {
  private readonly byUrl = new Map<string, Engagement>();
  private readonly countedStatusIds = new Set<string>();

  /** Record a status; returns the canonical URL, or null if it has no link. */
  add(status: MastodonStatus): string | null {
    const target = status.card?.url ?? status.url;
    if (!target) return null;

    const url = canonicalUrl(target);
    if (!this.countedStatusIds.has(status.id)) {
      this.countedStatusIds.add(status.id);
      const engagement = this.byUrl.get(url) ?? { favourites: 0, reblogs: 0 };
      engagement.favourites += status.favouritesCount;
      engagement.reblogs += status.reblogsCount;
      this.byUrl.set(url, engagement);
    }
    return url;
  }

  engagementFor(url: string): Engagement {
    return this.byUrl.get(url) ?? { favourites: 0, reblogs: 0 };
  }
}
