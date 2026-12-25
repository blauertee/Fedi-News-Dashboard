import type { PipelineEvent } from "../pipeline/Pipeline.js";
import type { NewsItem } from "../domain/models.js";
import type { TopicId } from "../domain/taxonomy.js";
import { TileWall } from "./TileWall.js";
import type { TileActions } from "./Tile.js";
import { ProgressiveOrderer } from "./ProgressiveOrderer.js";
import { byRank, isHidden } from "../pipeline/stages/Ranker.js";
import { getConfig } from "../config/Config.js";
import { isOlderThan } from "../util/age.js";
import { createLogger } from "../util/log.js";

const log = createLogger("dashboard");

export interface ProgressiveOptions {
  /** Paint once this fraction (0–1) of candidates have settled. */
  fraction: number;
  /** Reconcile-tick interval, ms. */
  reconcileMs: number;
  /** Paint anyway after this long, even below the fraction. */
  timeoutMs: number;
  /** Called when the wall order has drifted far from ranked order (or holds
   *  stale tiles) — the App raises the "reorder?" banner. */
  onDivergent?: () => void;
  /** Called whenever the item set changes, so the App can persist the cache. */
  onItemsChanged?: (items: NewsItem[]) => void;
  /** Tile opened — the App reinforces interest in the item's topics. */
  onOpen?: (item: NewsItem) => void;
  /** Send a URL out of the app via the platform's `Opener`. Required: without
   *  it, clicking a tile would silently do nothing. */
  onOpenExternal: (url: string) => void;
  /** "Not interested" on the whole tile — the App devalues all its topics. */
  onNotInterested?: (item: NewsItem) => void;
  /** "Not interested" in one specific topic from the tile's dropdown. */
  onNotInterestedTopic?: (item: NewsItem, topic: TopicId) => void;
  /** Reset a suppressing topic back to neutral (from the interest badge). */
  onResetTopic?: (topic: TopicId) => void;
  /** Block the tile's outlet entirely — the App persists the domain block. */
  onBlockOutlet?: (item: NewsItem) => void;
  /** Whether an outlet domain is currently blocked (filters the cached wall). */
  isBlocked?: (domain: string) => boolean;
}

/**
 * Top-level view controller. Two entry points: a cold `load()` that streams the
 * pipeline with first-paint gating, and a warm `seed()` that paints cached tiles
 * instantly (no loading screen). Afterward the wall stays live: `appendItems`
 * merges background-refresh results, the gentle reconcile loop nudges tiles
 * toward ranked order, `pruneExpired` drops day-old tiles once fresher ones
 * arrive, and a large UI-vs-ranked divergence raises the reorder prompt.
 */
export class Dashboard {
  private readonly wall: TileWall;
  private readonly orderer = new ProgressiveOrderer();
  private readonly items: NewsItem[] = [];
  /** URLs the user removed in this tab (dismissed, blocked outlet, pushed past
   *  the hide gate) — never re-added by a refresh or another tab's results.
   *  Expired tiles aren't listed: a merge prunes them again anyway. */
  private readonly removed = new Set<string>();
  private reconcileTimer: ReturnType<typeof setInterval> | null = null;
  private lastNotifiedAt = 0;

  constructor(
    root: HTMLElement,
    private readonly opts: ProgressiveOptions,
  ) {
    const container = root.querySelector<HTMLElement>("#tile-wall");
    if (!container) throw new Error("#tile-wall element not found");
    const actions: TileActions = {
      onOpen: (item) => {
        item.read = true;
        this.opts.onOpen?.(item);
      },
      onOpenExternal: (url) => this.opts.onOpenExternal(url),
      onNotInterested: (item) => {
        this.opts.onNotInterested?.(item);
        this.removeByUrl(item.canonicalUrl);
      },
      onNotInterestedTopic: (item, topic) => {
        this.opts.onNotInterestedTopic?.(item, topic);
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
  }

  /** Final items currently held (first paint + late arrivals). Read by debug. */
  get currentItems(): NewsItem[] {
    return this.items;
  }

  /** Canonical URLs currently on the wall (what a refresh treats as "known"). */
  knownUrls(): Set<string> {
    return new Set(this.items.map((i) => i.canonicalUrl));
  }

  /** Canonical URLs currently rendered as tiles (refreshed first by the stats budget). */
  visibleUrls(): Set<string> {
    return new Set(this.visibleItems().map((i) => i.canonicalUrl));
  }

  /** How many tiles the wall renders at once; the rest stay in reserve. */
  private get maxVisible(): number {
    return getConfig().ui.tile.maxVisible;
  }

  /** The subset of `items` currently rendered as tiles (in `items` order). */
  private visibleItems(): NewsItem[] {
    return this.items.filter((i) => this.wall.has(i.canonicalUrl));
  }

  /** An item that must never reach the wall: a blocked outlet or a topic the
   *  user has (manually or by learning) driven past the hide gate. */
  private excluded(item: NewsItem): boolean {
    return Boolean(this.opts.isBlocked?.(item.outletDomain)) || isHidden(item);
  }

  /** Highest-scoring item not currently rendered and not blocked (rank 21+). */
  private bestReserve(): NewsItem | null {
    let best: NewsItem | null = null;
    for (const item of this.items) {
      if (this.wall.has(item.canonicalUrl)) continue;
      if (this.excluded(item)) continue;
      if (!best || byRank(item, best) < 0) best = item;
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

  /** Grow the window toward `maxVisible` and fill any empty placeholders from
   *  reserve — used after new items arrive. */
  private topUp(): void {
    while (this.wall.slotCount < this.maxVisible || this.wall.hasPlaceholder()) {
      const next = this.bestReserve();
      if (!next) break;
      if (this.wall.hasPlaceholder()) this.wall.fillPlaceholder(next);
      else this.wall.append(next);
    }
  }

  /** Warm start: paint the top-N cached tiles immediately; rest go to reserve. */
  seed(items: NewsItem[]): void {
    const allowed = items.filter((i) => !this.excluded(i));
    if (allowed.length === 0) return;
    const sorted = [...allowed].sort(byRank);
    this.items.push(...sorted);
    this.wall.paint(sorted.slice(0, this.maxVisible));
    this.startReconcile();
    this.opts.onItemsChanged?.(this.items);
    log.info("seeded from cache", {
      tiles: Math.min(sorted.length, this.maxVisible),
      reserve: Math.max(0, sorted.length - this.maxVisible),
    });
  }

  /** Cold start: stream the pipeline with first-paint gating (no cache). */
  async load(events: AsyncIterable<PipelineEvent>): Promise<void> {
    this.wall.showLoading(0, 0);
    let total = 0;
    let settled = 0;
    let painted = false;
    const kept: NewsItem[] = [];

    const paint = (): void => {
      if (painted) return;
      painted = true;
      const sorted = [...kept].filter((i) => !this.excluded(i)).sort(byRank);
      this.items.push(...sorted);
      this.wall.paint(sorted.slice(0, this.maxVisible));
      this.startReconcile();
      log.info("first paint", { tiles: Math.min(sorted.length, this.maxVisible) });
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
          this.wall.showEmpty();
          empty = true;
          continue;
        }
        this.wall.showLoading(0, total);
        continue;
      }
      if (event.type !== "settled") continue; // no known URLs on a cold load

      settled++;
      if (!painted) {
        if (event.item) kept.push(event.item);
        this.wall.showLoading(settled, total);
        if (settled >= Math.ceil(this.opts.fraction * total)) {
          clearTimeout(timer);
          log.info("first paint via threshold", { settled, total });
          paint();
        }
      } else if (event.item) {
        // Post-first-paint arrivals join the reserve; only render if the visible
        // window still has room (it usually filled at first paint) and the item
        // isn't excluded (blocked outlet / hidden topic).
        this.items.push(event.item);
        if (!this.excluded(event.item) && this.wall.slotCount < this.maxVisible) {
          this.wall.append(event.item);
        }
      }
    }

    clearTimeout(timer);
    if (empty) return;
    if (!painted) paint();
    log.info("load complete", { tiles: this.wall.size });
    if (this.wall.isEmpty()) this.wall.showEmpty();
    this.opts.onItemsChanged?.(this.items);
  }

  /** Merge background-refresh results: new items join the reserve, then top up
   *  the window / fill placeholders from the best of the reserve. */
  appendItems(items: NewsItem[]): void {
    const known = this.knownUrls();
    let added = 0;
    for (const item of items) {
      if (known.has(item.canonicalUrl)) continue;
      if (this.removed.has(item.canonicalUrl)) continue;
      if (this.excluded(item)) continue;
      this.items.push(item);
      added++;
    }
    if (added > 0) {
      this.topUp();
      this.startReconcile();
      this.opts.onItemsChanged?.(this.items);
      log.info("appended new items", { added, total: this.items.length, visible: this.wall.size });
    }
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
    for (const url of nowHidden) this.removeByUrl(url);
    if (changed > 0 || nowHidden.length > 0) {
      this.opts.onItemsChanged?.(this.items);
      log.info("applied score updates", { changed, hidden: nowHidden.length });
    }
  }

  /** Drop items whose source post aged past the TTL (keeps hovered tiles);
   *  each aged-out visible slot backfills from reserve, so nothing shifts. */
  pruneExpired(): void {
    const maxAge = getConfig().cache.maxItemAgeMs;
    const frozen = this.wall.frozenUrls();
    const expired = this.items.filter(
      (i) => isOlderThan(i.sourcePostCreatedAt, maxAge) && !frozen.has(i.canonicalUrl),
    );
    if (expired.length === 0) return;
    const drop = new Set(expired.map((i) => i.canonicalUrl));
    const visibleDropped = expired
      .filter((i) => this.wall.has(i.canonicalUrl))
      .map((i) => i.canonicalUrl);
    // Remove from the model first so backfill never re-selects an expired item.
    this.items.splice(0, this.items.length, ...this.items.filter((i) => !drop.has(i.canonicalUrl)));
    for (const url of visibleDropped) this.backfillSlot(url);
    this.opts.onItemsChanged?.(this.items);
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
    this.opts.onItemsChanged?.(this.items);
    log.info("tile dismissed", { url, visible: this.wall.size, total: this.items.length });
  }

  /** Remove every item from a blocked outlet; backfill each freed visible slot. */
  removeByDomain(domain: string): void {
    const matches = this.items.filter((i) => i.outletDomain === domain);
    if (matches.length === 0) return;
    const visibleDropped = matches
      .filter((i) => this.wall.has(i.canonicalUrl))
      .map((i) => i.canonicalUrl);
    for (const i of matches) this.removed.add(i.canonicalUrl);
    this.items.splice(0, this.items.length, ...this.items.filter((i) => i.outletDomain !== domain));
    for (const url of visibleDropped) this.backfillSlot(url);
    this.opts.onItemsChanged?.(this.items);
    log.info("outlet tiles removed", { domain, dropped: matches.length, total: this.items.length });
  }

  /** Re-sort by score and repaint the top-N (user-confirmed); drops stale tiles. */
  reorderAll(): void {
    const maxAge = getConfig().cache.maxItemAgeMs;
    const fresh = this.items.filter(
      (i) => !isOlderThan(i.sourcePostCreatedAt, maxAge) && !this.excluded(i),
    );
    fresh.sort(byRank);
    this.items.splice(0, this.items.length, ...fresh);
    this.wall.paint(fresh.slice(0, this.maxVisible));
    this.lastNotifiedAt = 0;
    this.opts.onItemsChanged?.(this.items);
    log.info("wall reordered", { visible: Math.min(fresh.length, this.maxVisible), total: fresh.length });
  }

  /**
   * Adopt another context's refresh result from the shared wall cache (used when
   * this tab missed the leader's broadcast): known items take the cached
   * version (fresh counts/scores), unknown ones join as new — except URLs this
   * tab removed itself. Nothing on screen moves; it's the same path as a
   * refresh (`applyUpdates` + `appendItems`).
   */
  mergeFrom(items: NewsItem[]): void {
    this.applyUpdates(items);
    this.appendItems(items);
    this.pruneExpired();
  }

  stop(): void {
    this.stopReconcile();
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
   * that is too old (shouldn't be on the wall at all) counts as maximally
   * displaced — its drift is the wall size — so stale tiles reliably trip the
   * prompt. When the mean exceeds the threshold the App is asked to offer a
   * full reorder (rate-limited by a cooldown).
   */
  private checkDivergence(): void {
    const { REORDER_DIVERGENCE_PER_TILE, REORDER_MIN_ITEMS, REORDER_COOLDOWN_MS } =
      getConfig().progressive;
    const visible = this.visibleItems();
    const count = visible.length;
    if (count < REORDER_MIN_ITEMS) return;

    const uiRank = this.wall.orderRanks();
    const globalRank = this.orderer.globalRank(visible);
    const maxAge = getConfig().cache.maxItemAgeMs;
    let total = 0;
    for (const item of visible) {
      total += isOlderThan(item.sourcePostCreatedAt, maxAge)
        ? count
        : Math.abs((uiRank.get(item.canonicalUrl) ?? 0) - (globalRank.get(item.canonicalUrl) ?? 0));
    }
    const mean = total / count;
    if (mean < REORDER_DIVERGENCE_PER_TILE) return;
    if (Date.now() - this.lastNotifiedAt < REORDER_COOLDOWN_MS) return;
    this.lastNotifiedAt = Date.now();
    log.info("wall order diverged; prompting reorder", { mean: Math.round(mean * 10) / 10 });
    this.opts.onDivergent?.();
  }
}
