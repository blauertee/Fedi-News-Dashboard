import type { NewsItem } from "../domain/models.js";
import type { RefreshWall } from "./RefreshCycle.js";
import { isHidden } from "../pipeline/stages/Ranker.js";
import { isItemExpired } from "../util/age.js";

/**
 * The wall as data only — what a refresh cycle needs when no view exists (the
 * extension background). It applies exactly the model rules the dashboard
 * applies to its item list (`ui/Dashboard`: `seed`, `applyUpdates`,
 * `appendItems`, `pruneExpired`), minus everything visual:
 *
 *  - blocked outlets, topics past the hide gate and dismissed stories never
 *    join (and a re-score that pushes an item past the gate drops it);
 *  - known URLs are never added twice, and `read` survives a re-score;
 *  - aged-off items are pruned (no tile is hovered here, so none is spared).
 */
export class HeadlessWall implements RefreshWall {
  private items: NewsItem[];
  private readonly dismissed: Set<string>;

  constructor(
    cached: NewsItem[],
    private readonly isBlocked: (domain: string) => boolean,
    /** Stories the user sent away, in any tab (`DismissedStore`). */
    dismissed: Iterable<string> = [],
  ) {
    this.dismissed = new Set(dismissed);
    this.items = cached.filter((i) => !this.excluded(i));
  }

  get currentItems(): NewsItem[] {
    return this.items;
  }

  /** On the wall, or sent away: nothing a refresh needs to build again. */
  knownUrls(): Set<string> {
    return new Set([...this.items.map((i) => i.canonicalUrl), ...this.dismissed]);
  }

  /** A story dismissed in a tab while the refresh runs. */
  dismiss(url: string): void {
    this.dismissed.add(url);
    this.items = this.items.filter((i) => i.canonicalUrl !== url);
  }

  applyUpdates(updates: NewsItem[]): void {
    if (updates.length === 0) return;
    const byUrl = new Map(updates.map((i) => [i.canonicalUrl, i]));
    this.items = this.items.flatMap((current) => {
      const next = byUrl.get(current.canonicalUrl);
      if (!next) return [current];
      if (current.read && !next.read) next.read = true;
      return isHidden(next) ? [] : [next];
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

  pruneExpired(now = Date.now()): void {
    this.items = this.items.filter((i) => !isItemExpired(i, now));
  }

  private excluded(item: NewsItem): boolean {
    return (
      this.isBlocked(item.outletDomain) || isHidden(item) || this.dismissed.has(item.canonicalUrl)
    );
  }
}
