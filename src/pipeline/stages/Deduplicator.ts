import type { Engagement, MastodonStatus } from "../../domain/models.js";
import { canonicalUrl } from "../../util/url.js";
import { originalOf } from "../../sources/sourceKind.js";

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

  /**
   * Record a status; returns the canonical URL, or null if it has no link.
   * `link` is the article a post without a card points to (`ContentFilter.linkOf`),
   * so the same story posted with and without a card is one item — and so is one
   * posted as an archived copy, if the copy's address names the original.
   */
  add(status: MastodonStatus, link: string | null = null): string | null {
    const target = status.card?.url ?? link ?? status.url;
    if (!target) return null;

    const url = canonicalUrl(originalOf(target));
    if (!this.countedStatusIds.has(status.id)) {
      this.countedStatusIds.add(status.id);
      const engagement = this.byUrl.get(url) ?? { favourites: 0, reblogs: 0 };
      engagement.favourites += status.favouritesCount;
      engagement.reblogs += status.reblogsCount;
      this.byUrl.set(url, engagement);
    }
    return url;
  }

  /**
   * Two URLs turned out to be the same article (a shortened link and its
   * target): `from`'s engagement counts for `into`.
   */
  merge(from: string, into: string): void {
    const moved = this.byUrl.get(from);
    if (!moved || from === into) return;
    const target = this.engagementFor(into);
    this.byUrl.delete(from);
    this.byUrl.set(into, {
      favourites: target.favourites + moved.favourites,
      reblogs: target.reblogs + moved.reblogs,
    });
  }

  engagementFor(url: string): Engagement {
    return this.byUrl.get(url) ?? { favourites: 0, reblogs: 0 };
  }
}
