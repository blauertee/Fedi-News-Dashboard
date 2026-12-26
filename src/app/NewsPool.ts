import type { NewsItem } from "../domain/models.js";
import type { RefreshWall } from "./RefreshCycle.js";
import { isItemExpired } from "../util/age.js";

/**
 * The news pool: every item the refreshes have collected, as data. A tab and the
 * extension background keep the same one, and nothing on the page is drawn from
 * it — an edition is composed from it (`ui/editionLogic`) and carries its own
 * copies. The rules:
 *
 *  - blocked outlets and dismissed stories never join;
 *  - known URLs are never added twice, and `read` survives a re-score;
 *  - what the user's interests hide stays in: the composer leaves it out, and an
 *    undone "Less like this" brings it back;
 *  - expired items are dropped once fresher ones have come.
 */
export class NewsPool implements RefreshWall {
  private items: NewsItem[];
  private readonly dismissed: Set<string>;

  constructor(
    cached: NewsItem[] = [],
    private readonly isBlocked: (domain: string) => boolean = () => false,
    /** Stories the user sent away, in any tab (`DismissedStore`). */
    dismissed: Iterable<string> = [],
    /** Addresses of the stories on the page, if there is one: their counts are read first. */
    private readonly onPage?: () => Set<string>,
  ) {
    this.dismissed = new Set(dismissed);
    this.items = cached.filter((i) => !this.excluded(i));
  }

  get currentItems(): NewsItem[] {
    return this.items;
  }

  /** In the pool, or sent away: nothing a refresh needs to build again. */
  knownUrls(): Set<string> {
    return new Set([...this.items.map((i) => i.canonicalUrl), ...this.dismissed]);
  }

  visibleUrls(): Set<string> | undefined {
    return this.onPage?.();
  }

  /** A story dismissed in a tab while the refresh runs. */
  dismiss(url: string): void {
    this.dismissed.add(url);
    this.items = this.items.filter((i) => i.canonicalUrl !== url);
  }

  /** Mark stories read (all outlets' articles of one, say). Returns whether anything changed. */
  markRead(urls: Iterable<string>): boolean {
    const read = new Set(urls);
    const hit = this.items.filter((i) => read.has(i.canonicalUrl) && !i.read);
    for (const item of hit) item.read = true;
    return hit.length > 0;
  }

  applyUpdates(updates: NewsItem[]): void {
    if (updates.length === 0) return;
    const byUrl = new Map(updates.map((i) => [i.canonicalUrl, i]));
    this.items = this.items.map((current) => {
      const next = byUrl.get(current.canonicalUrl);
      if (!next) return current;
      if (current.read && !next.read) next.read = true;
      return next;
    });
  }

  appendItems(items: NewsItem[]): void {
    const known = this.knownUrls();
    for (const item of items) {
      if (known.has(item.canonicalUrl) || this.excluded(item)) continue;
      known.add(item.canonicalUrl);
      this.items.push(item);
    }
  }

  /** Take over what another tab or the background has saved. */
  mergeFrom(items: NewsItem[]): void {
    this.applyUpdates(items);
    this.appendItems(items);
    this.pruneExpired();
  }

  pruneExpired(now = Date.now()): void {
    this.items = this.items.filter((i) => !isItemExpired(i, now));
  }

  /** Empty it (the feed or the time span changed). Dismissals stay. */
  reset(): void {
    this.items = [];
  }

  private excluded(item: NewsItem): boolean {
    return this.isBlocked(item.outletDomain) || this.dismissed.has(item.canonicalUrl);
  }
}
