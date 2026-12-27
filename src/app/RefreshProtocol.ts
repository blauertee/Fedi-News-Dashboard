import type { NewsItem } from "../domain/models.js";

/**
 * The cross-context refresh protocol — shared by every dashboard tab and the
 * Firefox extension's background event page (`BackgroundRefresher`: takes the
 * same lock, runs the same `runRefreshCycle`, posts the same message).
 * These names are coordination identifiers like storage keys, not tunables, so
 * they live in code (AGENTS.md Rule 1 covers parameters, not identifiers);
 * changing one breaks interop between contexts running different builds.
 *
 *  1. Whoever refreshes holds the Web Lock `REFRESH_LOCK` for the whole cycle
 *     (timeline + stats + cache write), so at most one context refreshes at a
 *     time per profile/origin.
 *  2. On success it saves the pool, then the shared last-refresh
 *     timestamp (`WallCacheStore.saveLastFetch`) — in that order, so a reader
 *     that sees the new timestamp also sees the new pool.
 *  3. It then posts a `refreshed` message on `WALL_CHANNEL` carrying the delta,
 *     which other tabs merge without re-fetching. A tab that missed it (frozen,
 *     discarded, no BroadcastChannel) notices the newer timestamp when it next
 *     becomes visible and merges from the saved pool instead.
 *
 * "Load older" and a pool rebuild take the same lock (waiting); a refresh or
 * "Load older" run holding it is bounded by `refresh.scheduler.taskTimeoutMs`
 * (`platform/sync/Deadline.ts`), so a hung holder can't block the others.
 */
export const REFRESH_LOCK = "fedi-news:refresh";
/** Held while an edition is made and stored, so two tabs never make one each (`EditionStore`). */
export const EDITION_LOCK = "fedi-news:edition";
export const WALL_CHANNEL = "fedi-news:wall";

/** Messages on `WALL_CHANNEL`. */
export type WallMessage =
  | {
      type: "refreshed";
      /** The persisted last-refresh timestamp this result corresponds to. */
      at: number;
      /** Items new to the refresher's pool (receivers skip URLs they already hold or removed). */
      newItems: NewsItem[];
      /** Re-scored existing items (receivers apply only to URLs they hold). */
      updated: NewsItem[];
    }
  /**
   * Stories that only add to the pool — "Load older", filling the time span, or a
   * newly followed source's recent posts — already saved;
   * receivers add them to their reserve.
   */
  | { type: "older"; items: NewsItem[] }
  /** The names of the region's places have come after the current edition was made (it is marked so); a tab offers another. */
  | { type: "region" }
  /** The weather or simple mode changed (already stored); receivers show it anew. */
  | { type: "startPage" }
  /** The user dismissed a story, or took that back (already stored in `DismissedStore`); the next edition goes by it. */
  | { type: "dismissed"; url: string; dismissed: boolean }
  /** The user opened a story (already in `ReadHistoryStore`); receivers mark it once nobody is looking. */
  | { type: "read"; url: string }
  /** A new edition was composed and stored. A tab being looked at keeps the one it shows. */
  | { type: "edition"; id: string }
  /**
   * The pool is being rebuilt (feed source or time span changed). Sent while
   * the sender holds `REFRESH_LOCK`, after clearing the cache: receivers reload
   * settings, empty their pool and re-seed from the cache once the lock frees.
   */
  | { type: "reset" }
  /**
   * The user is signing out, or turned the background refresh off: a background
   * run in flight stops at once. Sent before anything is wiped, so nothing of
   * the old account is written after it. Tabs ignore it.
   */
  | { type: "stopBackground" }
  /** The followed hashtags or the switch for them changed (already stored); tabs look again. */
  | { type: "hashtags" }
  /** The user logged out; every tab reloads (to the login screen). */
  | { type: "loggedOut" }
  /** A saved profile file was loaded (settings + interests replaced); every tab reloads. */
  | { type: "profileReplaced" };
