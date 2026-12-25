import type { NewsItem } from "../domain/models.js";
import { byRank } from "../pipeline/stages/Ranker.js";

/**
 * The wall's decisions as pure functions (no DOM, no config reads), so the
 * invariants behind them are unit-tested from node (`scripts/wall.test.mjs`)
 * while `Dashboard` / `WallFooter` only apply the results to the page.
 */

/**
 * Wall order: live items by rank, then "Load older" items (`backfilledAt`) by
 * rank. Older stories extend the wall downward — they never outrank today's
 * news into the top just because they had longer to collect favourites.
 */
export function byWallRank(a: NewsItem, b: NewsItem): number {
  const older = Number(a.backfilledAt !== undefined) - Number(b.backfilledAt !== undefined);
  return older !== 0 ? older : byRank(a, b);
}

/** The wall filter in the header: everything, only articles, or only videos. */
export type WallFilter = "all" | "articles" | "videos";

export const WALL_FILTERS: readonly WallFilter[] = ["all", "articles", "videos"];

/** A stored or configured value as a filter, or `fallback` when it isn't one. */
export function asWallFilter(v: unknown, fallback: WallFilter = "all"): WallFilter {
  return WALL_FILTERS.includes(v as WallFilter) ? (v as WallFilter) : fallback;
}

/**
 * Whether the filter shows `item`. "Articles" are the stories to read (an
 * article that also embeds a clip included); "Videos" are the stories to
 * watch right here: video tiles and articles whose clip plays on this target
 * (`canPlay`: Android and the Chrome extension can't play every provider). A
 * video that only opens its site is listed under "All". The two overlap on
 * purpose — an article with a clip is both. The filter only hides: it never
 * removes items from the wall's model, so switching back is instant and needs
 * no fetch.
 */
export function passesFilter(
  item: NewsItem,
  filter: WallFilter,
  canPlay: (item: NewsItem) => boolean,
): boolean {
  if (filter === "articles") return item.kind === "article";
  if (filter === "videos") return canPlay(item);
  return true;
}

/** The reserve: items not rendered and not excluded, best first. */
export function reserveOf(
  items: readonly NewsItem[],
  isVisible: (url: string) => boolean,
  excluded: (item: NewsItem) => boolean,
): NewsItem[] {
  return items.filter((i) => !isVisible(i.canonicalUrl) && !excluded(i)).sort(byWallRank);
}

/**
 * "Show more": the visible window grows by `batch` and the best reserve items
 * fill it — appended after everything already shown, so nothing the user has
 * seen moves. Returns the new window size and the items to append (in order).
 * The window never shrinks; with an empty reserve it doesn't grow either.
 */
export function planShowMore(
  windowSize: number,
  shown: number,
  reserve: readonly NewsItem[],
  batch: number,
): { windowSize: number; append: NewsItem[] } {
  const room = Math.max(0, windowSize - shown);
  const append = reserve.slice(0, room + Math.max(0, batch));
  return { windowSize: Math.max(windowSize, shown + append.length), append };
}

/** What the end-of-wall control offers. */
export type FooterState = "hidden" | "showMore" | "loadOlder" | "loadingOlder" | "end";

/**
 * `showMore` while the reserve holds anything; then `loadOlder` (a network
 * fetch, always an explicit click) until the timeline is exhausted (`end`).
 * Hidden while the wall shows a loading/empty state (that state carries its own
 * actions).
 */
export function footerState(s: {
  wallHasState: boolean;
  reserveCount: number;
  loadingOlder: boolean;
  olderExhausted: boolean;
}): FooterState {
  if (s.wallHasState) return "hidden";
  if (s.reserveCount > 0) return "showMore";
  if (s.loadingOlder) return "loadingOlder";
  return s.olderExhausted ? "end" : "loadOlder";
}

/**
 * Whether the end of the wall should reveal the next batch by itself: only
 * from the reserve (never a network fetch), only up to `limit` shown tiles.
 */
export function shouldAutoReveal(state: FooterState, shown: number, limit: number): boolean {
  return state === "showMore" && shown < limit;
}

/**
 * New stories that deserve a place on the wall but aren't shown: items that
 * arrived by refresh since the wall was last rebuilt (`fresh`), rank within the
 * first `limit` places of the wall order, and aren't rendered yet.
 */
export function newTopUrls(
  items: readonly NewsItem[],
  isVisible: (url: string) => boolean,
  fresh: ReadonlySet<string>,
  limit: number,
  excluded: (item: NewsItem) => boolean,
): string[] {
  return items
    .filter((i) => !excluded(i))
    .sort(byWallRank)
    .slice(0, limit)
    .filter((i) => fresh.has(i.canonicalUrl) && !isVisible(i.canonicalUrl))
    .map((i) => i.canonicalUrl);
}

/** What to do when the wall has updates the user isn't seeing. */
export type UpdateDecision = "none" | "apply" | "pill";

/**
 * The one rule for surfacing updates. New top stories are applied in place
 * only when nobody is reading: the page is at the top and either the tab is
 * hidden or the user has been idle. Otherwise — scrolled down, hovering a
 * tile, mid-read — a pill offers them instead, and nothing moves. A wall whose
 * order merely drifted (or holds aged-out tiles) is never rebuilt on its own:
 * that always waits for the pill.
 */
export function decideUpdate(s: {
  newCount: number;
  outOfOrder: boolean;
  atTop: boolean;
  hidden: boolean;
  idle: boolean;
  autoApply: boolean;
}): UpdateDecision {
  if (s.newCount <= 0 && !s.outOfOrder) return "none";
  if (s.newCount > 0 && s.autoApply && s.atTop && (s.hidden || s.idle)) return "apply";
  return "pill";
}
