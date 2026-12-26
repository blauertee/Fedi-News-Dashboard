import type { Engagement, MastodonStatus, NewsItem, SharerStats } from "../domain/models.js";

/** What the posts that share a story say about it, besides the story. Pure. */

/** Whether the post is in the timeline because the user follows its author. */
export function isFollowed(status: MastodonStatus): boolean {
  return !status.boostedBy && !status.viaTag;
}

/** The post's counts as of now; that its author is followed is kept from `before` (a boost of it doesn't say so). */
export function sharerStats(status: MastodonStatus, at: number, before?: SharerStats): SharerStats {
  return {
    favourites: status.favouritesCount,
    reblogs: status.reblogsCount,
    at,
    acct: status.account.acct,
    ...(before?.followed || isFollowed(status) ? { followed: true as const } : {}),
  };
}

/** Whether nobody the user follows posted the story themselves: it only came through boosts. */
export function isBoostedOnly(item: Pick<NewsItem, "sharers" | "viaTag">): boolean {
  return !item.viaTag && !Object.values(item.sharers).some((s) => s.followed);
}

/**
 * A story's engagement without the boost that brought it here: without that one it
 * wouldn't be in the pool, so it says nothing — while a followed outlet's own post
 * starts at zero.
 */
export function countedEngagement(item: Pick<NewsItem, "sharers" | "viaTag" | "engagement">): Engagement {
  const { favourites, reblogs } = item.engagement;
  return { favourites, reblogs: isBoostedOnly(item) ? Math.max(0, reblogs - 1) : reblogs };
}

/** Whether a post hides its picture until somebody asks for it. */
export function isWarned({ sensitive, spoilerText }: Pick<MastodonStatus, "sensitive" | "spoilerText">): boolean {
  return Boolean(sensitive || spoilerText?.trim());
}

/**
 * Whether a story's picture is to be left out: somebody who shared it put a warning on
 * it, and nobody the user follows posted it without one.
 */
export function isMarkedSensitive(statuses: readonly MastodonStatus[]): boolean {
  return statuses.some(isWarned) && !statuses.some((s) => isFollowed(s) && !isWarned(s));
}
