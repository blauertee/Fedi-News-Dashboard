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
 *  2. On success it saves the wall cache, then the shared last-refresh
 *     timestamp (`WallCacheStore.saveLastFetch`) — in that order, so a reader
 *     that sees the new timestamp also sees the new wall.
 *  3. It then posts a `refreshed` message on `WALL_CHANNEL` carrying the delta,
 *     which other tabs merge without re-fetching. A tab that missed it (frozen,
 *     discarded, no BroadcastChannel) notices the newer timestamp when it next
 *     becomes visible and merges from the wall cache instead.
 *
 * "Load older" and a wall rebuild take the same lock (waiting); a refresh or
 * "Load older" run holding it is bounded by `refresh.scheduler.taskTimeoutMs`
 * (`platform/sync/Deadline.ts`), so a hung holder can't block the others.
 */
export const REFRESH_LOCK = "fedi-news:refresh";
export const WALL_CHANNEL = "fedi-news:wall";

/** Messages on `WALL_CHANNEL`. */
export type WallMessage =
  | {
      type: "refreshed";
      /** The persisted last-refresh timestamp this result corresponds to. */
      at: number;
      /** Items new to the refresher's wall (receivers skip URLs they already hold or removed). */
      newItems: NewsItem[];
      /** Re-scored existing items (receivers apply only to URLs they hold). */
      updated: NewsItem[];
    }
  /**
   * Stories that only add to the wall — "Load older", filling the time span, or a
   * newly followed source's recent posts — already saved to the wall cache;
   * receivers add them to their reserve.
   */
  | { type: "older"; items: NewsItem[] }
  /** The start page's shortcuts, weather or daily clip changed (already stored); receivers show them anew. */
  | { type: "startPage" }
  /** The user dismissed a story (already remembered in `DismissedStore`); receivers drop it too. */
  | { type: "dismissed"; url: string }
  /**
   * The wall is being rebuilt (feed source or time span changed). Sent while
   * the sender holds `REFRESH_LOCK`, after clearing the cache: receivers reload
   * settings, empty their wall and re-seed from the cache once the lock frees.
   */
  | { type: "reset" }
  /**
   * The user is signing out, or turned the background refresh off: a background
   * run in flight stops at once. Sent before anything is wiped, so nothing of
   * the old account is written after it. Tabs ignore it.
   */
  | { type: "stopBackground" }
  /** The user logged out; every tab reloads (to the login screen). */
  | { type: "loggedOut" }
  /** A saved profile file was loaded (settings + interests replaced); every tab reloads. */
  | { type: "profileReplaced" };
