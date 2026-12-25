import type { NewsItem } from "../domain/models.js";
import type { FeedRefresher } from "./FeedRefresher.js";
import type { StatsUpdater } from "./StatsUpdater.js";
import type { WallCacheStore } from "./WallCacheStore.js";
import type { TabChannel } from "../platform/sync/TabChannel.js";
import type { WallMessage } from "./RefreshProtocol.js";
import { RequestBudget } from "./RequestBudget.js";
import { throwIfAborted } from "../platform/sync/Deadline.js";
import { AppError } from "../platform/net/NetErrors.js";
import { getConfig } from "../config/Config.js";

/**
 * The wall a refresh cycle works on. The dashboard view (`ui/Dashboard`)
 * implements it for a tab; `HeadlessWall` implements it over a plain array for
 * the extension background, which has no view.
 */
export interface RefreshWall {
  /** Every item the wall holds (what gets saved to the wall cache). */
  readonly currentItems: NewsItem[];
  /** Canonical URLs on the wall — what the refresh treats as already known. */
  knownUrls(): Set<string>;
  /** URLs rendered as tiles (re-fetched first); absent: the top by rank. */
  visibleUrls?(): Set<string>;
  /** Take re-scored existing items in place. */
  applyUpdates(items: NewsItem[]): void;
  /** Take new items (known URLs and excluded items are skipped). */
  appendItems(items: NewsItem[]): void;
  /** Drop items that aged off the wall. */
  pruneExpired(): void;
}

export interface RefreshCycleDeps {
  refresher: FeedRefresher;
  statsUpdater: StatsUpdater;
  wallCache: WallCacheStore;
  channel: TabChannel<WallMessage>;
  /**
   * Whether the account the run started with is still signed in — asked right
   * before the wall is saved. A tab needs no such check: a logout reloads it.
   */
  stillSignedIn?: () => Promise<boolean>;
  /**
   * The start page's share of the cycle: weather and the daily clip, if switched
   * on and due (`startpage/services.ts`). Runs alongside the news, never throws,
   * and is done before the other tabs are told.
   */
  startPage?: { refresh(signal?: AbortSignal): Promise<void> };
  now?: () => number;
}

export interface RefreshCycleResult {
  /** The last-refresh timestamp that was persisted and broadcast. */
  at: number;
  newItems: NewsItem[];
  updated: NewsItem[];
  /** API requests spent from the tick's budget (timeline pages excluded). */
  requests: number;
}

/**
 * One refresh — the body shared by a dashboard tab (`App.refreshFeed`) and the
 * extension background (`BackgroundRefresher`), so both follow
 * `RefreshProtocol` identically. The caller holds `REFRESH_LOCK` and runs this
 * under `withDeadline` (`signal`).
 *
 * Two steps share one request budget: (1) the pipeline fetches the timeline
 * delta (plus due pending-card re-checks), (2) the stats updater re-scores the
 * existing items, re-fetching the stalest sharers within what's left. Then the
 * wall is saved, then the cursor and timestamp, then the delta is posted on
 * `WALL_CHANNEL` — unless the run was abandoned (`signal`), when another
 * context may hold the lock, or the account signed out. Throws on failure;
 * nothing is committed then.
 */
export async function runRefreshCycle(
  deps: RefreshCycleDeps,
  wall: RefreshWall,
  opts: { signal?: AbortSignal; onProgress?: (done: number, total: number) => void } = {},
): Promise<RefreshCycleResult> {
  const startPage = deps.startPage?.refresh(opts.signal) ?? Promise.resolve();
  try {
    return await refreshNews(deps, wall, opts, startPage);
  } finally {
    // Also when the news failed: the forecast doesn't depend on the instance.
    await startPage;
  }
}

async function refreshNews(
  deps: RefreshCycleDeps,
  wall: RefreshWall,
  opts: { signal?: AbortSignal; onProgress?: (done: number, total: number) => void },
  startPage: Promise<void>,
): Promise<RefreshCycleResult> {
  const { signal } = opts;
  const budget = new RequestBudget(getConfig().refresh.statsUpdater.requestBudget);
  // Fetch new items first (this folds them into the baseline), then re-score
  // existing ones — passing the statuses the timeline already returned for
  // known URLs so the updater only re-fetches the gaps. Sequential so the
  // updater never reads the topic tree / baseline mid-write.
  const { newItems, knownStatuses } = await deps.refresher.refresh(
    wall.knownUrls(),
    budget,
    // An abandoned run goes on for a while; whoever watched it has moved on.
    (done, total) => signal?.aborted || opts.onProgress?.(done, total),
  );
  throwIfAborted(signal);
  const visibleUrls = wall.visibleUrls?.();
  const updated = await deps.statsUpdater.update(wall.currentItems, knownStatuses, {
    budget,
    ...(visibleUrls ? { visibleUrls } : {}),
  });
  throwIfAborted(signal);
  wall.applyUpdates(updated);
  wall.appendItems(newItems);
  // Stories age off only when fresher ones take their place.
  if (newItems.length > 0) wall.pruneExpired();
  if (deps.stillSignedIn && !(await deps.stillSignedIn())) {
    throw new AppError("signed out while refreshing", "signIn");
  }
  throwIfAborted(signal);
  // Wall first, then cursor + timestamp (RefreshProtocol), then tell the others.
  await deps.wallCache.save(wall.currentItems);
  throwIfAborted(signal);
  await deps.refresher.commitCursor();
  const at = (deps.now ?? Date.now)();
  await deps.wallCache.saveLastFetch(at);
  await startPage;
  deps.channel.post({ type: "refreshed", at, newItems, updated });
  return { at, newItems, updated, requests: budget.spent };
}
