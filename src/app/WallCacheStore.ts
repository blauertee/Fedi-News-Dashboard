import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import type { NewsItem } from "../domain/models.js";
import { getConfig } from "../config/Config.js";
import { isOlderThan } from "../util/age.js";
import { createLogger } from "../util/log.js";

const log = createLogger("wall-cache");
const KEY = "wallItems";
/** Bump when the cached NewsItem shape changes (see AGENTS.md). */
const REVISION = 1;

/**
 * Persists the rendered wall to the CACHE tier so the next open paints instantly
 * instead of showing a loading screen — "rather yesterday's tiles than a
 * spinner". The cache keeps ALL items, including stale ones; pruning is deferred
 * (see `isExpired`) until a refresh has fresher content to replace them. Bulky
 * and fully recomputable, so it lives in CACHE (dropped on logout). Writes are
 * serialized like the other CACHE stores to avoid read-modify-write races.
 */
export class WallCacheStore {
  private chain: Promise<void> = Promise.resolve();

  constructor(private readonly storage: StorageFacade) {}

  /** Every cached item (empty if nothing stored). Stale items are NOT filtered. */
  async load(): Promise<NewsItem[]> {
    return (await this.storage.get<NewsItem[]>("CACHE", KEY, REVISION)) ?? [];
  }

  async save(items: NewsItem[]): Promise<void> {
    await this.serialize(async () => {
      await this.storage.set("CACHE", KEY, items, REVISION);
      log.debug("wall cached", { count: items.length });
    });
  }

  async clear(): Promise<void> {
    await this.storage.set("CACHE", KEY, [], REVISION);
  }

  private serialize<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
}

/** Whether an item's source post is older than the configured cache TTL (24h). */
export function isExpired(item: NewsItem, now = Date.now()): boolean {
  return isOlderThan(item.sourcePostCreatedAt, getConfig().cache.maxItemAgeMs, now);
}
