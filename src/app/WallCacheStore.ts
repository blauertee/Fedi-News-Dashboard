import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import type { NewsItem } from "../domain/models.js";
import { isItemExpired } from "../util/age.js";
import { createLogger } from "../util/log.js";

const log = createLogger("wall-cache");
const KEY = "wallItems";
/** Bump when the cached NewsItem shape changes (see AGENTS.md). Rev 2:
 *  `sourceStatusIds: string[]` became per-sharer counts (`sharers`). Rev 3:
 *  optional `backfilledAt` ("Load older" items). Rev 4: optional `video`
 *  (inline playback). Rev 5: optional `section` and `flags`, and the posting
 *  account on each sharer (`acct`). */
const REVISION = 5;
/** Epoch ms of the last *successful* refresh — shared by every tab. */
const FETCH_TS_KEY = "lastFetchAt";
const FETCH_TS_REVISION = 1;
const CURSOR_KEY = "timelineCursor";
const CURSOR_REVISION = 1;
const OLDER_KEY = "olderCursor";
/** Rev 2: optional `gap`. Rev 3: `oldestAt` on both ends (filling the pool). */
const OLDER_REVISION = 3;

/** The `since_id` cursor of the feed source the wall was last refreshed from. */
export interface TimelineCursor {
  /** Feed source identity (`home` / `list:<id>`); a different source = no cursor. */
  source: string;
  /** Newest timeline entry id the last complete fetch saw. */
  sinceId: string;
}

/**
 * Where paging backwards — filling the pool, then "Load older" — continues for a
 * feed source: the oldest raw timeline id the wall has covered (`max_id` for the
 * next page), and whether the timeline has no more statuses below it.
 */
export interface OlderCursor {
  source: string;
  maxId: string;
  /** When the entry `maxId` was posted (epoch ms): how far back the wall reaches. 0 = unknown. */
  oldestAt: number;
  exhausted: boolean;
  /**
   * A stretch a delta refresh skipped (more had been posted since the last
   * refresh than one refresh fetches): below `maxId` (posted at `oldestAt`),
   * above `sinceId`. It is filled before paging continues below the cursor's
   * own `maxId`.
   */
  gap?: { maxId: string; oldestAt: number; sinceId: string };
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

  /** Whether a wall was saved at all — possibly without stories. An update that
   *  changed the item shape discards the saved one (AGENTS.md Rule 4). */
  async isSaved(): Promise<boolean> {
    return (await this.storage.get("CACHE", KEY, REVISION)) !== null;
  }

  async save(items: NewsItem[]): Promise<void> {
    await this.serialize(async () => {
      await this.storage.set("CACHE", KEY, items, REVISION);
      log.debug("wall cached", { count: items.length });
    });
  }

  /** Empty the wall and forget both cursors and the refresh time (a rebuild). */
  async clear(): Promise<void> {
    await this.serialize(async () => {
      await this.storage.set("CACHE", KEY, [], REVISION);
      await this.storage.delete("CACHE", CURSOR_KEY);
      await this.storage.delete("CACHE", OLDER_KEY);
      await this.storage.delete("CACHE", FETCH_TS_KEY);
    });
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
    if ((await this.load()).length === 0) return null;
    return this.lastSeenId(source);
  }

  /** The same without the cold-wall rule: the newest id seen, even if nothing in it was news. */
  async lastSeenId(source: string): Promise<string | null> {
    const cursor = await this.storage.get<TimelineCursor>("CACHE", CURSOR_KEY, CURSOR_REVISION);
    return cursor?.source === source ? cursor.sinceId : null;
  }

  async saveCursor(cursor: TimelineCursor): Promise<void> {
    await this.storage.set("CACHE", CURSOR_KEY, cursor, CURSOR_REVISION);
  }

  /**
   * How far back the wall reaches in `source`, or null: none yet, another source,
   * or no saved wall it belongs to (an update discarded it). An empty but saved
   * wall counts — nothing in that stretch was news, and paging goes on below it.
   */
  async loadOlderCursor(source: string): Promise<OlderCursor | null> {
    const cursor = await this.storage.get<OlderCursor>("CACHE", OLDER_KEY, OLDER_REVISION);
    if (!cursor || cursor.source !== source) return null;
    return (await this.isSaved()) ? cursor : null;
  }

  async saveOlderCursor(cursor: OlderCursor): Promise<void> {
    await this.storage.set("CACHE", OLDER_KEY, cursor, OLDER_REVISION);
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

/** Whether an item has aged off the wall (see `isItemExpired`). */
export function isExpired(item: NewsItem, now = Date.now()): boolean {
  return isItemExpired(item, now);
}
