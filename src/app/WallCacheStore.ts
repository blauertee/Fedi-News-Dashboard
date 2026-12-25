import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import type { NewsItem } from "../domain/models.js";
import { getConfig } from "../config/Config.js";
import { isOlderThan } from "../util/age.js";
import { createLogger } from "../util/log.js";

const log = createLogger("wall-cache");
const KEY = "wallItems";
/** Bump when the cached NewsItem shape changes (see AGENTS.md). Rev 2:
 *  `sourceStatusIds: string[]` became per-sharer counts (`sharers`). */
const REVISION = 2;
/** Epoch ms of the last *successful* refresh — shared by every tab. */
const FETCH_TS_KEY = "lastFetchAt";
const FETCH_TS_REVISION = 1;
const CURSOR_KEY = "timelineCursor";
const CURSOR_REVISION = 1;

/** The `since_id` cursor of the feed source the wall was last refreshed from. */
export interface TimelineCursor {
  /** Feed source identity (`home` / `list:<id>`); a different source = no cursor. */
  source: string;
  /** Newest timeline entry id the last complete fetch saw. */
  sinceId: string;
}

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
    await this.storage.delete("CACHE", CURSOR_KEY);
  }

  /** When the feed was last fetched (ms epoch), or null if never. Lets a reload
   *  paint the cached wall without re-hitting the API until the refresh interval
   *  has actually elapsed. */
  async loadLastFetch(): Promise<number | null> {
    return (await this.storage.get<number>("CACHE", FETCH_TS_KEY, FETCH_TS_REVISION)) ?? null;
  }

  /** Record a completed feed fetch (defaults to now). */
  async saveLastFetch(at = Date.now()): Promise<void> {
    await this.storage.set("CACHE", FETCH_TS_KEY, at, FETCH_TS_REVISION);
  }

  /**
   * The delta cursor for `source`, or null when there is none for it — never
   * fetched, the source changed since, or the wall cache is cold (an empty wall
   * must be rebuilt from a full window, not from a delta).
   */
  async loadCursor(source: string): Promise<string | null> {
    const cursor = await this.storage.get<TimelineCursor>("CACHE", CURSOR_KEY, CURSOR_REVISION);
    if (!cursor || cursor.source !== source) return null;
    if ((await this.load()).length === 0) return null;
    return cursor.sinceId;
  }

  async saveCursor(cursor: TimelineCursor): Promise<void> {
    await this.storage.set("CACHE", CURSOR_KEY, cursor, CURSOR_REVISION);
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
