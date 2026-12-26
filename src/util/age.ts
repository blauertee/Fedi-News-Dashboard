import type { NewsItem } from "../domain/models.js";
import { getConfig } from "../config/Config.js";

/** Whether an ISO 8601 timestamp is older than `ms` milliseconds (NaN → false). */
export function isOlderThan(iso: string, ms: number, now = Date.now()): boolean {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? false : now - t > ms;
}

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
