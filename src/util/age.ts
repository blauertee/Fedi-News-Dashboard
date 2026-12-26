import type { NewsItem } from "../domain/models.js";
import { getConfig } from "../config/Config.js";

/** Whether an ISO 8601 timestamp is older than `ms` milliseconds (NaN → false). */
export function isOlderThan(iso: string, ms: number, now = Date.now()): boolean {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? false : now - t > ms;
}

/**
 * When a story came out (epoch ms), which is what its age counts from: by its page's own word,
 * so that an old article somebody shares again isn't new — but never later than the post
 * about it, and by that one if nothing else is known. NaN if the post's date can't be read.
 */
export function cameOutAt(item: Pick<NewsItem, "sourcePostCreatedAt" | "publishedAt">): number {
  const posted = Date.parse(item.sourcePostCreatedAt);
  const declared = Date.parse(item.publishedAt ?? "");
  return Number.isNaN(declared) ? posted : Math.min(posted, declared);
}

/** The same as the page shows and remembers it (ISO 8601). */
export function cameOutOn(item: Pick<NewsItem, "sourcePostCreatedAt" | "publishedAt">): string {
  const at = cameOutAt(item);
  return Number.isNaN(at) ? item.sourcePostCreatedAt : new Date(at).toISOString();
}

/**
 * A declared date of publication as ISO 8601, or null if it is none. A mere day (or its
 * midnight, as many sites write it) may have been any time of that day: its end is taken, so that
 * nothing passes for older than it can be. 1970 is an empty field, not a year.
 */
export function declaredTime(text: string | null | undefined): string | null {
  const day = /^(\d{4})-(\d\d)-(\d\d)(?:T00:00(?::00(?:\.0+)?)?(?:Z|[+-]\d\d:?\d\d)?)?$/.exec(text?.trim() ?? "");
  const at = day ? new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3]) + 1).getTime() - 1 : Date.parse(text ?? "");
  return at > DAY_MS ? new Date(at).toISOString() : null; // not for NaN either
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Whether an item has aged out of the pool: its source post is older than
 * `cache.maxItemAgeMs` — unless "Load older" fetched it less than
 * `cache.backfillKeepMs` ago (such items are old by definition).
 */
export function isItemExpired(
  item: Pick<NewsItem, "sourcePostCreatedAt" | "backfilledAt">,
  now = Date.now(),
): boolean {
  const { maxItemAgeMs, backfillKeepMs } = getConfig().cache;
  if (item.backfilledAt !== undefined && now - item.backfilledAt < backfillKeepMs) return false;
  return isOlderThan(item.sourcePostCreatedAt, maxItemAgeMs, now);
}
