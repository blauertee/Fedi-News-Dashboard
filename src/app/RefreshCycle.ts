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
import { createLogger } from "../util/log.js";

const log = createLogger("refresh-cycle");

/**
 * What a refresh cycle works on: the news pool (`app/NewsPool`), the same in a
 * tab and in the extension background.
 */
export interface RefreshPool {
  /** Every item it holds (what gets saved). */
  readonly currentItems: NewsItem[];
  /** Canonical URLs the refresh treats as already known. */
  knownUrls(): Set<string>;
  /** URLs on the page (re-fetched first); undefined: the top by rank. */
  visibleUrls?(): Set<string> | undefined;
  /** Take re-scored existing items in place. */
  applyUpdates(items: NewsItem[]): void;
  /** Take new items (known URLs and excluded items are skipped). */
  appendItems(items: NewsItem[]): void;
  /** Drop items that aged out of the pool. */
  pruneExpired(): void;
}

export interface RefreshCycleDeps {
  refresher: FeedRefresher;
  statsUpdater: StatsUpdater;
  wallCache: WallCacheStore;
  channel: TabChannel<WallMessage>;
  /**
   * Whether the account the run started with is still signed in — asked right
   * before the pool is saved. A tab needs no such check: a logout reloads it.
   */
  stillSignedIn?: () => Promise<boolean>;
  /**
   * The start page's share of the cycle: the weather, if switched
   * on and due (`startpage/services.ts`). Runs alongside the news, never throws,
   * and is done before the other tabs are told. The region's places are waited for only at
   * the very end: a slow service must hold up neither the news nor the other tabs.
   */
  startPage?: { refresh(signal?: AbortSignal): Promise<void>; refreshRegion?(signal?: AbortSignal): Promise<void> };
  /**
   * The daily look at which hashtags to follow (`hashtags/HashtagController`), if
   * switched on. Last of all, when everything else is stored and announced; never throws.
   */
  hashtags?: { evaluate(items: readonly NewsItem[], signal?: AbortSignal): Promise<void> };
  now?: () => number;
}

export interface RefreshCycleOptions {
  signal?: AbortSignal;
  onProgress?: (done: number, total: number) => void;
  /** Each new story as soon as it is complete — long before the run is, on a slow server. */
  onItem?: (item: NewsItem) => void;
  /** Every new story is there; what follows (like counts, older stories) isn't worth waiting for. */
  onFetched?: () => void;
  /** API requests the two steps may spend; default: a tab's `refresh.statsUpdater.requestBudget`. */
  requestBudget?: number;
  /**
   * Timeline pages `fillPool` may fetch, paid for from `requestBudget` (they
   * are set aside before the like counts are read). Default: a tab's own
   * allowance, `refresh.poolBackfill.maxPagesPerRun`, outside the budget.
   */
  backfillPages?: number;
}

export interface RefreshCycleResult {
  /** The last-refresh timestamp that was persisted and broadcast. */
  at: number;
  newItems: NewsItem[];
  updated: NewsItem[];
  /** API requests spent from the tick's budget (timeline pages excluded, unless `backfillPages` was given). */
  requests: number;
  /** Stories added while completing the time span (`fillPool`). */
  backfilled: number;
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
 * pool is saved, then the cursor and timestamp, then the delta is posted on
 * `WALL_CHANNEL` — unless the run was abandoned (`signal`), when another
 * context may hold the lock, or the account signed out. Throws on failure;
 * nothing is committed then.
 *
 * With that committed, whatever is still missing of the pool's time span is
 * filled in (`fillPool`).
 */
export async function runRefreshCycle(
  deps: RefreshCycleDeps,
  pool: RefreshPool,
  opts: RefreshCycleOptions = {},
): Promise<RefreshCycleResult> {
  const startPage = deps.startPage?.refresh(opts.signal) ?? Promise.resolve();
  const region = deps.startPage?.refreshRegion?.(opts.signal);
  try {
    return await refreshNews(deps, pool, opts, startPage);
  } finally {
    // Also when the news failed: the forecast doesn't depend on the instance.
    await startPage;
    // Or the browser may stop the background before the answer is there.
    await region;
  }
}

async function refreshNews(
  deps: RefreshCycleDeps,
  pool: RefreshPool,
  opts: RefreshCycleOptions,
  startPage: Promise<void>,
): Promise<RefreshCycleResult> {
  const { signal } = opts;
  const now = deps.now ?? Date.now;
  const startedAt = now();
  const budget = new RequestBudget(opts.requestBudget ?? getConfig().refresh.statsUpdater.requestBudget);
  // Fetch new items first (this folds them into the baseline), then re-score
  // existing ones — passing the statuses the timeline already returned for
  // known URLs so the updater only re-fetches the gaps. Sequential so the
  // updater never reads the topic tree / baseline mid-write.
  const { newItems, knownStatuses } = await deps.refresher.refresh(
    pool.knownUrls(),
    budget,
    // An abandoned run goes on for a while; whoever watched it has moved on.
    (done, total) => signal?.aborted || opts.onProgress?.(done, total),
    pool.currentItems,
    (item) => signal?.aborted || opts.onItem?.(item),
  );
  throwIfAborted(signal);
  opts.onFetched?.();
  const maxPages =
    opts.backfillPages === undefined
      ? undefined
      : (await deps.refresher.needsBackfill(now())) ? budget.take(opts.backfillPages) : 0;
  const visibleUrls = pool.visibleUrls?.();
  const updated = await deps.statsUpdater.update(pool.currentItems, knownStatuses, {
    budget,
    ...(visibleUrls ? { visibleUrls } : {}),
  });
  throwIfAborted(signal);
  pool.applyUpdates(updated);
  pool.appendItems(newItems);
  // Stories age off only when fresher ones take their place.
  if (newItems.length > 0) pool.pruneExpired();
  await assertSignedIn(deps);
  throwIfAborted(signal);
  // Pool first, then cursor + timestamp (RefreshProtocol), then tell the others.
  await deps.wallCache.save(pool.currentItems);
  throwIfAborted(signal);
  await deps.refresher.commitCursor();
  const at = now();
  await deps.wallCache.saveLastFetch(at);
  await startPage;
  deps.channel.post({ type: "refreshed", at, newItems, updated });
  const backfilled = await fillPool(deps, pool, {
    startedAt,
    ...(maxPages === undefined ? {} : { maxPages }),
    ...(signal ? { signal } : {}),
  });
  await deps.hashtags?.evaluate(pool.currentItems, signal);
  return { at, newItems, updated, requests: budget.spent, backfilled };
}

/**
 * Complete the pool's time span: page backwards from where its coverage ends
 * until it reaches back over `feed.MIN_TIME_WINDOW_MS`, in steps of
 * `refresh.poolBackfill.pagesPerStep` pages. Each step's stories join the pool,
 * are saved with the moved cursor and posted to the other tabs before the next
 * begins, so nothing is lost when the run ends early — after
 * `maxPagesPerRun` pages or `maxRunMs`, on a failure (the refresh before it
 * stands; the next one continues here), or because it was abandoned.
 * `opts.maxPages` lowers that page limit (the background's smaller allowance).
 *
 * Usually there is nothing to do: refreshes keep a covered pool covered. The
 * caller holds `REFRESH_LOCK`. Returns how many stories were added. Throws only
 * if the run was abandoned or the account signed out.
 */
export async function fillPool(
  deps: Pick<RefreshCycleDeps, "refresher" | "wallCache" | "channel" | "stillSignedIn" | "now">,
  pool: RefreshPool,
  opts: { signal?: AbortSignal; startedAt?: number; maxPages?: number } = {},
): Promise<number> {
  const { signal } = opts;
  const now = deps.now ?? Date.now;
  const { pagesPerStep, maxPagesPerRun, maxRunMs } = getConfig().refresh.poolBackfill;
  const maxPages = Math.min(maxPagesPerRun, opts.maxPages ?? maxPagesPerRun);
  const stopAt = (opts.startedAt ?? now()) + maxRunMs;
  let pages = 0;
  let added = 0;
  while (pages < maxPages && now() < stopAt && (await deps.refresher.needsBackfill(now()))) {
    let step;
    try {
      step = await deps.refresher.backfill(
        pool.currentItems,
        pool.knownUrls(),
        Math.min(pagesPerStep, maxPages - pages),
        now(),
      );
    } catch (err) {
      throwIfAborted(signal);
      log.warn("filling the pool stopped; the next refresh continues", { pages, err: String(err) });
      break;
    }
    throwIfAborted(signal);
    if (step.pages === 0) break;
    pages += step.pages;
    added += step.newItems.length;
    pool.appendItems(step.newItems);
    await assertSignedIn(deps);
    await deps.wallCache.save(pool.currentItems);
    throwIfAborted(signal);
    await deps.refresher.commitOlderCursor();
    if (step.newItems.length > 0) deps.channel.post({ type: "older", items: step.newItems });
  }
  if (pages > 0) log.info("pool filled", { pages, added, stories: pool.currentItems.length });
  return added;
}

async function assertSignedIn(deps: Pick<RefreshCycleDeps, "stillSignedIn">): Promise<void> {
  if (deps.stillSignedIn && !(await deps.stillSignedIn())) {
    throw new AppError("signed out while refreshing", "signIn");
  }
}
