import type { PipelineEvent } from "../pipeline/Pipeline.js";
import type { NewsItem } from "../domain/models.js";
import type { TopicId } from "../domain/taxonomy.js";
import { TileWall, type EmptyView } from "./TileWall.js";
import type { TileActions } from "./Tile.js";
import { ProgressiveOrderer } from "./ProgressiveOrderer.js";
import { WallFooter } from "./WallFooter.js";
import {
  byWallRank,
  decideUpdate,
  footerState,
  newTopUrls,
  passesFilter,
  planShowMore,
  reserveOf,
  shouldAutoReveal,
  type FooterState,
  type WallFilter,
} from "./wallLogic.js";
import { isHidden } from "../pipeline/stages/Ranker.js";
import { getConfig } from "../config/Config.js";
import { getStrings, plural } from "../lang/Strings.js";
import { isItemExpired } from "../util/age.js";
import { createLogger } from "../util/log.js";

const log = createLogger("dashboard");

/** What the "no news" empty state should say about the current feed. */
export interface EmptyContext {
  /** The time window, in hours. */
  hours: number;
  /** Whether the feed is a list (vs the home timeline). */
  list: boolean;
}

export interface ProgressiveOptions {
  /** Paint once this fraction (0–1) of candidates have settled. */
  fraction: number;
  /** Reconcile-tick interval, ms. */
  reconcileMs: number;
  /** Paint anyway after this long, even below the fraction. */
  timeoutMs: number;
  /**
   * New stories (or a drifted order) the user isn't seeing: show the update
   * pill with `newCount` (0 = "stories updated"), or hide it (`null`).
   */
  onUpdates?: (newCount: number | null) => void;
  /** Called whenever the item set changes, so the App can persist the cache. */
  onItemsChanged?: (items: NewsItem[]) => void;
  /** Tile opened — the App reinforces interest in the item's topics. */
  onOpen?: (item: NewsItem) => void;
  /** Whether an item's video can play in the wall's own player (see `TileActions.canPlay`). */
  canPlay?: (item: NewsItem) => boolean;
  /** Play an item's video in the player; the App counts it as an open. */
  onPlay?: (item: NewsItem) => void;
  /** The wall filter the page starts with (All / Articles / Videos). */
  filter?: WallFilter;
  /** The Dashboard changed the filter itself (the empty state's "Show everything"). */
  onFilterChange?: (filter: WallFilter) => void;
  /** Send a URL out of the app via the platform's `Opener`. Required: without
   *  it, clicking a tile would silently do nothing. */
  onOpenExternal: (url: string) => void;
  /** "Not interested" on the whole tile — the App devalues all its topics. */
  onNotInterested?: (item: NewsItem) => void;
  /** The user sent a story away (either "Not interested") — the App remembers it. */
  onDismissed?: (url: string) => void;
  /** "Not interested" in one specific topic from the tile's dropdown. */
  onNotInterestedTopic?: (item: NewsItem, topic: TopicId) => void;
  /** Reset a suppressing topic back to neutral (from the interest badge). */
  onResetTopic?: (topic: TopicId) => void;
  /** Block the tile's outlet entirely — the App persists the domain block. */
  onBlockOutlet?: (item: NewsItem) => void;
  /** Whether an outlet domain is currently blocked (filters the cached wall). */
  isBlocked?: (domain: string) => boolean;
  /** "Load older stories" — the App fetches and calls `appendOlder`. */
  onLoadOlder?: () => void;
  /** Empty-state actions: open Settings (time span / list), Interests, or the
   *  instance's explore page to find news accounts. */
  onOpenSettings?: () => void;
  onOpenInterests?: () => void;
  onFindAccounts?: () => void;
  /** Empty-state action when blocked websites emptied the wall: unblock them all. */
  onUnblockAll?: () => void;
  /** The current feed's window/source, for the empty-state wording. */
  emptyContext?: () => EmptyContext;
}

/**
 * Top-level view controller. Two entry points: a cold `load()` that streams the
 * pipeline with first-paint gating, and a warm `seed()` that paints cached tiles
 * instantly (no loading screen). Afterward the wall stays live:
 *
 *  - **Growing.** It starts at `ui.tile.maxVisible` tiles; the end-of-wall
 *    footer reveals more from the reserve ("Show more stories", also automatic
 *    near the end), then fetches older ones ("Load older stories"). Both only
 *    append below what's shown.
 *  - **Updates.** `appendItems` merges refresh results into the reserve. New
 *    stories that rank onto the wall are applied in place only while nobody is
 *    reading (at the top and idle, or hidden at the top); otherwise the update
 *    pill offers them (`wallLogic.decideUpdate`). A drifted order or aged-out
 *    tiles raise the same pill — never a rebuild on its own.
 *  - The gentle reconcile loop nudges tiles toward ranked order, `pruneExpired`
 *    drops day-old tiles once fresher ones arrive, and an empty wall explains
 *    why, with buttons that lead somewhere useful.
 */
export class Dashboard {
  private readonly wall: TileWall;
  private readonly footer: WallFooter;
  private readonly orderer = new ProgressiveOrderer();
  private readonly items: NewsItem[] = [];
  /** URLs that stay off this wall: dismissed (here, in another tab, on an
   *  earlier visit — `setDismissed`) or pushed past the hide gate — never
   *  re-added by a refresh or another tab's results. Expired tiles and blocked
   *  outlets aren't listed: they are recognised as such again anyway. */
  private readonly removed = new Set<string>();
  /** URLs that arrived by refresh since the wall was last rebuilt — the
   *  candidates the update pill counts as "new stories". */
  private readonly fresh = new Set<string>();
  private reconcileTimer: ReturnType<typeof setInterval> | null = null;
  private lastNotifiedAt = 0;
  /** How many slots the wall shows; grows with "Show more" / "Load older". */
  private visibleLimit = getConfig().ui.tile.maxVisible;
  /** Items the last seed/load had to leave out (blocked / hidden) — for the empty state. */
  private hiddenCount = 0;
  /** …of which from a blocked outlet (offers "Unblock all websites"). */
  private blockedCount = 0;
  private older = { loading: false, exhausted: false, note: "" };
  private footerShown: FooterState = "hidden";
  /** The count the pill last showed — it's re-raised only when that changes,
   *  so a dismissed pill stays dismissed until something new arrives. */
  private pillCount: number | null = null;
  private lastInputAt = 0;
  /** The header filter: which of the held items the wall shows. */
  private filter: WallFilter;

  constructor(
    root: HTMLElement,
    private readonly opts: ProgressiveOptions,
  ) {
    const container = root.querySelector<HTMLElement>("#tile-wall");
    if (!container) throw new Error("#tile-wall element not found");
    this.filter = opts.filter ?? "all";
    const actions: TileActions = {
      onOpen: (item) => {
        item.read = true;
        this.opts.onOpen?.(item);
      },
      canPlay: this.canPlay,
      onPlay: (item) => {
        item.read = true;
        this.opts.onPlay?.(item);
      },
      onOpenExternal: (url) => this.opts.onOpenExternal(url),
      onNotInterested: (item) => {
        this.opts.onNotInterested?.(item);
        this.opts.onDismissed?.(item.canonicalUrl);
        this.removeByUrl(item.canonicalUrl);
      },
      onNotInterestedTopic: (item, topic) => {
        this.opts.onNotInterestedTopic?.(item, topic);
        this.opts.onDismissed?.(item.canonicalUrl);
        this.removeByUrl(item.canonicalUrl);
      },
      onResetTopic: (item, topic) => {
        this.opts.onResetTopic?.(topic);
        // Optimistically clear the suppression so the badge disappears at once;
        // the exact score follows on the next refresh/reorder.
        item.interestSignal = Math.max(0, item.interestSignal);
        item.gatingTopic = null;
        if (this.wall.has(item.canonicalUrl)) this.wall.append(item);
      },
      onBlockOutlet: (item) => {
        this.opts.onBlockOutlet?.(item);
        this.removeByDomain(item.outletDomain);
      },
    };
    this.wall = new TileWall(container, actions);
    this.footer = new WallFooter(container, {
      onShowMore: () => this.showMore(),
      onLoadOlder: () => this.opts.onLoadOlder?.(),
      canAutoReveal: () =>
        shouldAutoReveal(this.footerShown, this.wall.slotCount, getConfig().ui.wall.autoRevealLimit),
    });
    // Any input means someone is reading: updates then wait for the pill.
    const touch = (): void => {
      this.lastInputAt = Date.now();
    };
    for (const type of ["pointerdown", "pointermove", "keydown", "wheel", "touchstart", "scroll"]) {
      window.addEventListener(type, touch, { passive: true });
    }
  }

  /** Final items currently held (first paint + late arrivals). Read by debug. */
  get currentItems(): NewsItem[] {
    return this.items;
  }

  /** Canonical URLs a refresh needn't rebuild: on the wall, or removed from it. */
  knownUrls(): Set<string> {
    return new Set([...this.items.map((i) => i.canonicalUrl), ...this.removed]);
  }

  /** Stories dismissed elsewhere (another tab, an earlier visit): keep them off this wall. */
  setDismissed(urls: Iterable<string>): void {
    for (const url of urls) {
      this.removed.add(url);
      this.removeByUrl(url);
    }
  }

  /** Canonical URLs currently rendered as tiles (refreshed first by the stats budget). */
  visibleUrls(): Set<string> {
    return new Set(this.visibleItems().map((i) => i.canonicalUrl));
  }

  /** Change progressive options live (Settings), without a reload. */
  updateOptions(next: { fraction?: number; reconcileMs?: number }): void {
    if (next.fraction !== undefined) this.opts.fraction = next.fraction;
    if (next.reconcileMs !== undefined && next.reconcileMs !== this.opts.reconcileMs) {
      this.opts.reconcileMs = next.reconcileMs;
      if (this.reconcileTimer) {
        this.stopReconcile();
        this.startReconcile();
      }
    }
  }

  /** The subset of `items` currently rendered as tiles (in `items` order). */
  private visibleItems(): NewsItem[] {
    return this.items.filter((i) => this.wall.has(i.canonicalUrl));
  }

  /** An item that must never reach the wall: a blocked outlet or a topic the
   *  user has (manually or by learning) driven past the hide gate. */
  private excluded = (item: NewsItem): boolean =>
    Boolean(this.opts.isBlocked?.(item.outletDomain)) || isHidden(item);

  private isShown = (url: string): boolean => this.wall.has(url);

  /**
   * Not for the wall right now: excluded for good, or merely filtered out by
   * the header filter. Filtered items stay in `items` (and the cache) — the
   * filter only decides what's painted, revealed and counted as new.
   */
  private offWall = (item: NewsItem): boolean => this.excluded(item) || !this.passes(item);

  private passes = (item: NewsItem): boolean => passesFilter(item, this.filter, this.canPlay);

  private canPlay = (item: NewsItem): boolean => Boolean(item.video && this.opts.canPlay?.(item));

  /**
   * Show a different slice of the held items — no fetch, nothing dropped. The
   * wall is repainted from the top of the new slice (an explicit switch, so no
   * card flips), the window size is kept, and the page scrolls to the top.
   */
  setFilter(filter: WallFilter): void {
    if (filter === this.filter) return;
    this.filter = filter;
    const shown = this.items.filter((i) => !this.offWall(i)).sort(byWallRank);
    if (shown.length > 0) this.wall.paint(shown.slice(0, this.visibleLimit));
    else if (this.items.length > 0 || !this.wall.hasState()) this.showEmptyState();
    this.pillCount = null;
    this.opts.onUpdates?.(null);
    this.refreshFooter();
    window.scrollTo({ top: 0 });
    log.info("wall filter changed", { filter, shown: Math.min(shown.length, this.visibleLimit) });
  }

  /**
   * The playable video after `url` in wall order (rank, as the wall shows it,
   * within the current filter) — the player's "Next video". From the top when
   * `url` isn't among them; null after the last one.
   */
  nextVideo(url: string): NewsItem | null {
    const videos = this.items
      .filter((i) => !this.offWall(i) && this.canPlay(i))
      .sort(byWallRank);
    const at = videos.findIndex((i) => i.canonicalUrl === url);
    return videos[at + 1] ?? null;
  }

  /** Highest-ranked item not currently rendered and not excluded. */
  private bestReserve(): NewsItem | null {
    let best: NewsItem | null = null;
    for (const item of this.items) {
      if (this.wall.has(item.canonicalUrl)) continue;
      if (this.offWall(item)) continue;
      if (!best || byWallRank(item, best) < 0) best = item;
    }
    return best;
  }

  /** Backfill a just-freed visible slot with the best reserve item (flip-in),
   *  or leave an empty placeholder when the reserve is exhausted. */
  private backfillSlot(freedUrl: string): void {
    const next = this.bestReserve();
    if (next) this.wall.replaceTile(freedUrl, next);
    else this.wall.emptySlot(freedUrl);
  }

  /** Grow the rendered wall toward `visibleLimit` and fill any empty
   *  placeholders from the reserve — only ever appending below what's shown. */
  private topUp(): void {
    while (this.wall.slotCount < this.visibleLimit || this.wall.hasPlaceholder()) {
      const next = this.bestReserve();
      if (!next) break;
      if (this.wall.hasPlaceholder()) this.wall.fillPlaceholder(next);
      else this.wall.append(next);
    }
  }

  /**
   * Warm start: paint the top-N cached tiles immediately; rest go to reserve.
   * Joins whatever is already here (another tab's result may arrive while the
   * cache is read). Doesn't report `onItemsChanged`: writing back what was just
   * read could only overwrite a newer wall another tab has saved meanwhile.
   */
  seed(cached: NewsItem[]): void {
    const known = this.knownUrls();
    const items = cached.filter((i) => !known.has(i.canonicalUrl));
    const allowed = items.filter((i) => !this.excluded(i));
    this.countHidden(items, allowed);
    this.items.push(...allowed);
    const sorted = [...this.items].sort(byWallRank);
    this.startReconcile();
    if (sorted.length === 0) {
      // Every cached story is blocked or hidden: say so instead of a blank page.
      this.showEmptyState();
      this.refreshFooter();
      return;
    }
    const shown = sorted.filter(this.passes);
    if (shown.length > 0) this.wall.paint(shown.slice(0, this.visibleLimit));
    else this.showEmptyState();
    this.refreshFooter();
    log.info("seeded from cache", {
      tiles: Math.min(sorted.length, this.visibleLimit),
      reserve: Math.max(0, sorted.length - this.visibleLimit),
      hidden: this.hiddenCount,
    });
  }

  /** Cold start: stream the pipeline with first-paint gating (no cache). */
  async load(events: AsyncIterable<PipelineEvent>): Promise<void> {
    this.items.length = 0; // a retry starts over, whatever a failed load left behind
    this.wall.showLoading(0, 0);
    this.refreshFooter();
    let total = 0;
    let settled = 0;
    let painted = false;
    const kept: NewsItem[] = [];

    const paint = (): void => {
      if (painted) return;
      painted = true;
      const allowed = kept.filter((i) => !this.excluded(i));
      this.countHidden(kept, allowed);
      const sorted = allowed.sort(byWallRank);
      this.items.push(...sorted);
      const shown = sorted.filter(this.passes);
      if (shown.length > 0) this.wall.paint(shown.slice(0, this.visibleLimit));
      this.startReconcile();
      log.info("first paint", { tiles: Math.min(sorted.length, this.visibleLimit) });
    };

    const timer = setTimeout(() => {
      if (!painted) {
        log.info("first paint via timeout");
        paint();
      }
    }, this.opts.timeoutMs);

    let empty = false;
    for await (const event of events) {
      if (event.type === "total") {
        total = event.count;
        if (total === 0) {
          // Keep draining (don't `return`): the source finishes its own
          // bookkeeping (delta cursor, pending cards) after the last event.
          clearTimeout(timer);
          empty = true;
          continue;
        }
        this.wall.showLoading(0, total);
        continue;
      }
      if (event.type !== "settled") continue; // no known URLs on a cold load

      settled++;
      const item = event.item && !this.removed.has(event.item.canonicalUrl) ? event.item : null;
      if (!painted) {
        if (item) kept.push(item);
        this.wall.showLoading(settled, total);
        if (settled >= Math.ceil(this.opts.fraction * total)) {
          clearTimeout(timer);
          log.info("first paint via threshold", { settled, total });
          paint();
        }
      } else if (item) {
        // Post-first-paint arrivals join the reserve; only render if the visible
        // window still has room (it usually filled at first paint) and the item
        // isn't excluded (blocked outlet / hidden topic).
        this.items.push(item);
        if (this.excluded(item)) this.hiddenCount++;
        else if (this.passes(item) && this.wall.slotCount < this.visibleLimit) {
          this.wall.append(item);
        }
      }
    }

    clearTimeout(timer);
    if (!empty && !painted) paint();
    if (empty) this.startReconcile();
    log.info("load complete", { tiles: this.wall.size });
    if (this.wall.isEmpty()) this.showEmptyState();
    this.opts.onItemsChanged?.(this.items);
    this.refreshFooter();
  }

  /** Merge background-refresh results (own, another tab's, or the cache's):
   *  new items join the reserve, the window's free room is topped up, and new
   *  top stories are surfaced by the update rule (apply in place, or the pill). */
  appendItems(items: NewsItem[]): void {
    const known = this.knownUrls();
    let added = 0;
    for (const item of items) {
      if (known.has(item.canonicalUrl)) continue;
      if (this.removed.has(item.canonicalUrl)) continue;
      if (this.excluded(item)) continue;
      this.items.push(item);
      if (item.backfilledAt === undefined) this.fresh.add(item.canonicalUrl);
      added++;
    }
    if (added > 0) {
      this.topUp();
      this.startReconcile();
      this.opts.onItemsChanged?.(this.items);
      log.info("appended new items", { added, total: this.items.length, visible: this.wall.size });
      this.evaluateUpdates(false);
      this.refreshFooter();
    }
  }

  /** "Load older" results: they extend the wall at the bottom straight away. */
  appendOlder(items: NewsItem[]): void {
    const known = this.knownUrls();
    let added = 0;
    for (const item of items) {
      if (known.has(item.canonicalUrl) || this.removed.has(item.canonicalUrl)) continue;
      if (this.excluded(item)) continue;
      this.items.push(item);
      added++;
    }
    if (added > 0) {
      this.visibleLimit = Math.max(this.visibleLimit, this.wall.slotCount) + added;
      this.topUp();
      this.startReconcile();
      this.opts.onItemsChanged?.(this.items);
    }
    log.info("appended older items", { added, visible: this.wall.size });
    this.refreshFooter();
  }

  /** Reflect a "Load older" run: loading, the timeline exhausted, or a note
   *  (a failure, or nothing found in that stretch). */
  setOlderState(next: { loading?: boolean; exhausted?: boolean; note?: string }): void {
    this.older = { ...this.older, note: "", ...next };
    if (this.older.loading && this.wall.hasState()) this.wall.showLoading(0, 0);
    if (!this.older.loading && this.wall.isEmpty() && this.wall.slotCount === 0) {
      this.showEmptyState();
    }
    this.refreshFooter();
  }

  /** "Show more stories": reveal the next batch from the reserve, below the rest. */
  showMore(): void {
    const reserve = reserveOf(this.items, this.isShown, this.offWall);
    const plan = planShowMore(
      this.visibleLimit,
      this.wall.slotCount,
      reserve,
      getConfig().ui.wall.showMoreBatch,
    );
    this.visibleLimit = plan.windowSize;
    for (const item of plan.append) {
      if (!this.wall.fillPlaceholder(item)) this.wall.append(item);
    }
    log.info("show more", { added: plan.append.length, visible: this.wall.size });
    this.refreshFooter();
  }

  /** Apply re-scored existing tiles (fresh interaction counts) in place. */
  applyUpdates(items: NewsItem[]): void {
    if (items.length === 0) return;
    const byUrl = new Map(items.map((i) => [i.canonicalUrl, i]));
    let changed = 0;
    const nowHidden: string[] = [];
    for (let i = 0; i < this.items.length; i++) {
      const current = this.items[i]!;
      const next = byUrl.get(current.canonicalUrl);
      if (!next) continue;
      // `read` is local UI state: an update computed elsewhere (another tab,
      // or before the user opened the tile) must not clear it.
      if (current.read && !next.read) next.read = true;
      this.items[i] = next;
      // A re-score can push a tile past the hide gate (interest learned from
      // other tiles); drop it like a dismissal rather than render it.
      if (isHidden(next)) {
        nowHidden.push(next.canonicalUrl);
        continue;
      }
      // Only touch the wall for items actually rendered; reserve items just
      // update their data (they'd otherwise get spuriously appended as tiles).
      if (this.wall.has(next.canonicalUrl)) this.wall.append(next);
      changed++;
    }
    this.hiddenCount += nowHidden.length;
    for (const url of nowHidden) this.removeByUrl(url);
    if (changed > 0 || nowHidden.length > 0) {
      this.opts.onItemsChanged?.(this.items);
      log.info("applied score updates", { changed, hidden: nowHidden.length });
    }
  }

  /** Drop items that aged off the wall (keeps hovered tiles); each aged-out
   *  visible slot backfills from reserve, so nothing shifts. */
  pruneExpired(): void {
    const frozen = this.wall.frozenUrls();
    const expired = this.items.filter((i) => isItemExpired(i) && !frozen.has(i.canonicalUrl));
    if (expired.length === 0) return;
    const drop = new Set(expired.map((i) => i.canonicalUrl));
    const visibleDropped = expired
      .filter((i) => this.wall.has(i.canonicalUrl))
      .map((i) => i.canonicalUrl);
    // Remove from the model first so backfill never re-selects an expired item.
    this.items.splice(0, this.items.length, ...this.items.filter((i) => !drop.has(i.canonicalUrl)));
    for (const url of visibleDropped) this.backfillSlot(url);
    this.hiddenCount = this.blockedCount = 0; // if this empties the wall, it's for lack of news
    this.explainIfEmpty();
    this.opts.onItemsChanged?.(this.items);
    this.refreshFooter();
    log.info("pruned expired tiles", { dropped: drop.size, total: this.items.length });
  }

  /** Dismiss a tile ("not interested"): flip the best reserve item into its slot
   *  (or leave a placeholder if the reserve is empty) — nothing else moves. */
  removeByUrl(url: string): void {
    const idx = this.items.findIndex((i) => i.canonicalUrl === url);
    if (idx === -1) return;
    const wasVisible = this.wall.has(url);
    this.items.splice(idx, 1);
    this.removed.add(url);
    if (wasVisible) this.backfillSlot(url);
    this.explainIfEmpty();
    this.opts.onItemsChanged?.(this.items);
    this.refreshFooter();
    log.info("tile dismissed", { url, visible: this.wall.size, total: this.items.length });
  }

  /** Remove every item from a blocked outlet; backfill each freed visible slot. */
  removeByDomain(domain: string): void {
    const matches = this.items.filter((i) => i.outletDomain === domain);
    if (matches.length === 0) return;
    const visibleDropped = matches
      .filter((i) => this.wall.has(i.canonicalUrl))
      .map((i) => i.canonicalUrl);
    this.items.splice(0, this.items.length, ...this.items.filter((i) => i.outletDomain !== domain));
    for (const url of visibleDropped) this.backfillSlot(url);
    this.hiddenCount += matches.length;
    this.blockedCount += matches.length;
    this.explainIfEmpty();
    this.opts.onItemsChanged?.(this.items);
    this.refreshFooter();
    log.info("outlet tiles removed", { domain, dropped: matches.length, total: this.items.length });
  }

  /**
   * Bring the whole wall up to date (the update pill, or automatically while
   * nobody is reading): re-sort, drop aged-out and excluded stories, and show
   * the top of the new order in the existing slots — changed slots flip, the
   * rest stay put, the wall keeps its length.
   */
  applyLatest(): void {
    const current = this.items.filter((i) => !isItemExpired(i) && !this.excluded(i));
    current.sort(byWallRank);
    this.items.splice(0, this.items.length, ...current);
    const shown = current.filter(this.passes);
    if (shown.length > 0) this.wall.repaintInPlace(shown.slice(0, this.visibleLimit));
    else this.showEmptyState();
    this.fresh.clear();
    this.lastNotifiedAt = 0;
    this.pillCount = null;
    this.opts.onUpdates?.(null);
    this.opts.onItemsChanged?.(this.items);
    this.refreshFooter();
    log.info("wall brought up to date", {
      visible: Math.min(current.length, this.visibleLimit),
      total: current.length,
    });
  }

  /**
   * Adopt another context's refresh result from the shared wall cache (used when
   * this tab missed the leader's broadcast): known items take the cached
   * version (fresh counts/scores), unknown ones join as new — except URLs this
   * tab removed itself. It's the same path as a refresh (`applyUpdates` +
   * `appendItems`), so new top stories follow the same update rule.
   */
  mergeFrom(items: NewsItem[]): void {
    this.applyUpdates(items);
    this.appendItems(items);
    this.pruneExpired();
  }

  /** Empty the wall for a rebuild (feed source / time span changed). Dismissals stay. */
  reset(): void {
    this.stopReconcile();
    this.items.length = 0;
    this.fresh.clear();
    this.hiddenCount = 0;
    this.blockedCount = 0;
    this.visibleLimit = getConfig().ui.tile.maxVisible;
    this.older = { loading: false, exhausted: false, note: "" };
    this.lastNotifiedAt = 0;
    this.pillCount = null;
    this.wall.showLoading(0, 0);
    this.opts.onUpdates?.(null);
    this.refreshFooter();
  }

  stop(): void {
    this.stopReconcile();
  }

  /** The wall couldn't load at all: an error card in place of the tiles. */
  showError(view: EmptyView): void {
    this.wall.showEmpty(view);
    this.refreshFooter();
  }

  private countHidden(all: NewsItem[], allowed: NewsItem[]): void {
    this.hiddenCount = all.length - allowed.length;
    this.blockedCount = all.filter((i) => this.opts.isBlocked?.(i.outletDomain)).length;
  }

  /** Re-evaluate what the end-of-wall control offers. */
  private refreshFooter(): void {
    const state = footerState({
      wallHasState: this.wall.hasState(),
      reserveCount: reserveOf(this.items, this.isShown, this.offWall).length,
      loadingOlder: this.older.loading,
      olderExhausted: this.older.exhausted,
    });
    this.footerShown = state;
    this.footer.render(state, this.older.note);
  }

  /** The last story (of the current filter) just left: an explanation instead of
   *  a page of blank slots. */
  private explainIfEmpty(): void {
    if (this.wall.hasState() || !this.wall.isEmpty()) return;
    if (this.items.every(this.offWall)) this.showEmptyState();
  }

  /** Replace the wall with the right empty state: everything hidden, or no news. */
  private showEmptyState(): void {
    const s = getStrings().tileWall;
    let view: EmptyView;
    const held = this.items.filter((i) => !this.excluded(i));
    if (this.filter !== "all" && held.length > 0) {
      // Stories exist, the filter just hides them all: say so, offer the way back.
      const videos = this.filter === "videos";
      view = {
        title: videos ? s.emptyVideosTitle : s.emptyArticlesTitle,
        text: videos ? s.emptyVideos : s.emptyArticles,
        actions: [{ label: s.emptyShowAll, onClick: () => this.resetFilter() }],
      };
      if (!this.older.exhausted) {
        view.actions.push({ label: s.emptyLoadOlder, onClick: () => this.opts.onLoadOlder?.() });
      }
    } else if (this.hiddenCount > 0) {
      view = {
        title: s.emptyHiddenTitle,
        text: plural(s.emptyHidden, this.hiddenCount),
        actions: [{ label: s.emptyInterests, onClick: () => this.opts.onOpenInterests?.() }],
      };
      // Blocked websites aren't listed in Interests: offer the way back here.
      if (this.blockedCount > 0) {
        view.actions.push({ label: s.emptyUnblock, onClick: () => this.opts.onUnblockAll?.() });
      }
    } else {
      const ctx = this.opts.emptyContext?.() ?? { hours: 0, list: false };
      const actions: EmptyView["actions"] = [];
      if (!this.older.exhausted) {
        actions.push({ label: s.emptyLoadOlder, onClick: () => this.opts.onLoadOlder?.() });
      }
      actions.push({ label: s.emptySettings, onClick: () => this.opts.onOpenSettings?.() });
      actions.push({ label: s.emptyFollow, onClick: () => this.opts.onFindAccounts?.() });
      const reason = plural(ctx.list ? s.emptyNoNewsList : s.emptyNoNews, ctx.hours);
      view = {
        title: s.emptyTitle,
        text: this.older.note ? `${reason} ${this.older.note}` : reason,
        actions,
      };
    }
    this.wall.showEmpty(view);
  }

  /** The empty state's "Show everything": back to All, and tell the App. */
  private resetFilter(): void {
    this.setFilter("all");
    this.opts.onFilterChange?.("all");
  }

  /**
   * Surface updates the user isn't seeing, by the one rule in
   * `wallLogic.decideUpdate`: apply in place while nobody is reading,
   * otherwise show the pill (nothing moves).
   */
  private evaluateUpdates(outOfOrder: boolean): void {
    const { autoApplyWhenIdle } = getConfig().ui.wall;
    const newCount = newTopUrls(this.items, this.isShown, this.fresh, this.visibleLimit, this.offWall).length;
    const decision = decideUpdate({
      newCount,
      outOfOrder,
      atTop: this.atTop(),
      hidden: document.hidden,
      idle: this.idle(),
      autoApply: autoApplyWhenIdle,
    });
    if (decision === "apply") {
      log.info("applying new stories in place (nobody reading)", { newCount });
      this.applyLatest();
    } else if (decision === "pill" && (outOfOrder || newCount !== this.pillCount)) {
      log.info("updates available; showing the pill", { newCount, outOfOrder });
      this.pillCount = newCount;
      this.opts.onUpdates?.(newCount);
    }
  }

  private atTop(): boolean {
    return window.scrollY <= getConfig().ui.wall.atTopPx;
  }

  /** Nobody reading: no recent input, no hovered tile, no open menu or dialog. */
  private idle(): boolean {
    if (Date.now() - this.lastInputAt < getConfig().ui.wall.idleMs) return false;
    if (this.wall.frozenUrls().size > 0) return false;
    return document.querySelector(".tile--menu-open, dialog[open]") === null;
  }

  private startReconcile(): void {
    if (this.reconcileTimer) return;
    this.reconcileTimer = setInterval(() => {
      // Reconcile orders only the rendered window among itself; reserve items
      // have no UI rank, so ranking over the visible subset keeps the cap useful.
      const visible = this.visibleItems();
      const swaps = this.orderer.swapCandidates(
        visible,
        this.wall.orderRanks(),
        this.wall.frozenUrls(),
        getConfig().progressive.RECONCILE_CAP,
      );
      if (swaps.length > 0) {
        this.wall.reconcile(this.orderer.globalRank(visible), swaps);
      }
      // New stories still waiting (pill shown): apply once nobody's reading.
      if (this.fresh.size > 0) this.evaluateUpdates(false);
      this.checkDivergence();
    }, this.opts.reconcileMs);
  }

  private stopReconcile(): void {
    if (this.reconcileTimer) {
      clearInterval(this.reconcileTimer);
      this.reconcileTimer = null;
    }
  }

  /**
   * Mean per-tile displacement between on-screen order and ranked order. A tile
   * that aged off the wall counts as maximally displaced — its drift is the
   * wall size — so stale tiles reliably trip it. Past the threshold the update
   * pill offers to bring the wall up to date (rate-limited by a cooldown).
   */
  private checkDivergence(): void {
    const { REORDER_DIVERGENCE_PER_TILE, REORDER_MIN_ITEMS, REORDER_COOLDOWN_MS } =
      getConfig().progressive;
    const visible = this.visibleItems();
    const count = visible.length;
    if (count < REORDER_MIN_ITEMS) return;

    const uiRank = this.wall.orderRanks();
    const globalRank = this.orderer.globalRank(visible);
    let total = 0;
    for (const item of visible) {
      total += isItemExpired(item)
        ? count
        : Math.abs((uiRank.get(item.canonicalUrl) ?? 0) - (globalRank.get(item.canonicalUrl) ?? 0));
    }
    const mean = total / count;
    if (mean < REORDER_DIVERGENCE_PER_TILE) return;
    if (Date.now() - this.lastNotifiedAt < REORDER_COOLDOWN_MS) return;
    this.lastNotifiedAt = Date.now();
    log.info("wall order diverged", { mean: Math.round(mean * 10) / 10 });
    this.evaluateUpdates(true);
  }
}
