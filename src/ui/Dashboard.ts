import type { Pipeline } from "../pipeline/Pipeline.js";
import type { NewsItem } from "../domain/models.js";
import type { TopicId } from "../domain/taxonomy.js";
import { TileWall } from "./TileWall.js";
import type { TileActions } from "./Tile.js";
import { ProgressiveOrderer } from "./ProgressiveOrderer.js";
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
  /** "Not interested" on the whole tile — the App devalues all its topics. */
  onNotInterested?: (item: NewsItem) => void;
  /** "Not interested" in one specific topic from the tile's dropdown. */
  onNotInterestedTopic?: (item: NewsItem, topic: TopicId) => void;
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
      onNotInterested: (item) => {
        this.opts.onNotInterested?.(item);
        this.removeByUrl(item.canonicalUrl);
      },
      onNotInterestedTopic: (item, topic) => {
        this.opts.onNotInterestedTopic?.(item, topic);
        this.removeByUrl(item.canonicalUrl);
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

  /** Warm start: paint cached tiles (including stale ones) immediately. */
  seed(items: NewsItem[]): void {
    const visible = items.filter((i) => !this.opts.isBlocked?.(i.outletDomain));
    if (visible.length === 0) return;
    const sorted = [...visible].sort((a, b) => b.score - a.score);
    this.items.push(...sorted);
    this.wall.paint(sorted);
    this.startReconcile();
    this.opts.onItemsChanged?.(this.items);
    log.info("seeded from cache", { tiles: sorted.length });
  }

  /** Cold start: stream the pipeline with first-paint gating (no cache). */
  async load(pipeline: Pipeline): Promise<void> {
    this.wall.showLoading(0, 0);
    let total = 0;
    let settled = 0;
    let painted = false;
    const kept: NewsItem[] = [];

    const paint = (): void => {
      if (painted) return;
      painted = true;
      const sorted = [...kept].sort((a, b) => b.score - a.score);
      this.items.push(...sorted);
      this.wall.paint(sorted);
      this.startReconcile();
      log.info("first paint", { tiles: sorted.length });
    };

    const timer = setTimeout(() => {
      if (!painted) {
        log.info("first paint via timeout");
        paint();
      }
    }, this.opts.timeoutMs);

    for await (const event of pipeline.run()) {
      if (event.type === "total") {
        total = event.count;
        if (total === 0) {
          clearTimeout(timer);
          this.wall.showEmpty();
          return;
        }
        this.wall.showLoading(0, total);
        continue;
      }
      if (event.type === "known") continue; // cold load has no known URLs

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
        this.wall.append(event.item);
        this.items.push(event.item);
      }
    }

    clearTimeout(timer);
    if (!painted) paint();
    log.info("load complete", { tiles: this.wall.size });
    if (this.wall.isEmpty()) this.wall.showEmpty();
    this.opts.onItemsChanged?.(this.items);
  }

  /** Merge background-refresh results: append genuinely new items to the tail. */
  appendItems(items: NewsItem[]): void {
    const known = this.knownUrls();
    let added = 0;
    for (const item of items) {
      if (known.has(item.canonicalUrl)) continue;
      if (this.opts.isBlocked?.(item.outletDomain)) continue;
      this.items.push(item);
      this.wall.append(item);
      added++;
    }
    if (added > 0) {
      this.startReconcile();
      this.opts.onItemsChanged?.(this.items);
      log.info("appended new items", { added, total: this.items.length });
    }
  }

  /** Apply re-scored existing tiles (fresh interaction counts) in place. */
  applyUpdates(items: NewsItem[]): void {
    if (items.length === 0) return;
    const byUrl = new Map(items.map((i) => [i.canonicalUrl, i]));
    let changed = 0;
    for (let i = 0; i < this.items.length; i++) {
      const next = byUrl.get(this.items[i]!.canonicalUrl);
      if (!next) continue;
      this.items[i] = next;
      this.wall.append(next); // present → Tile.update() in place (no relayout)
      changed++;
    }
    if (changed > 0) {
      this.opts.onItemsChanged?.(this.items);
      log.info("applied score updates", { changed });
    }
  }

  /** Drop items whose source post aged past the TTL (keeps hovered tiles). */
  pruneExpired(): void {
    const maxAge = getConfig().cache.maxItemAgeMs;
    const frozen = this.wall.frozenUrls();
    const expired = this.items.filter(
      (i) => isOlderThan(i.sourcePostCreatedAt, maxAge) && !frozen.has(i.canonicalUrl),
    );
    if (expired.length === 0) return;
    const drop = new Set(expired.map((i) => i.canonicalUrl));
    this.items.splice(0, this.items.length, ...this.items.filter((i) => !drop.has(i.canonicalUrl)));
    this.wall.removeTiles(drop);
    this.opts.onItemsChanged?.(this.items);
    log.info("pruned expired tiles", { dropped: drop.size, total: this.items.length });
  }

  /** Drop a single dismissed tile ("not interested") with a flip, no reflow. */
  removeByUrl(url: string): void {
    const idx = this.items.findIndex((i) => i.canonicalUrl === url);
    if (idx === -1) return;
    this.items.splice(idx, 1);
    this.wall.removeTiles([url]);
    this.opts.onItemsChanged?.(this.items);
    log.info("tile dismissed", { url, total: this.items.length });
  }

  /** Drop every tile from a blocked outlet domain (with flips, no reflow). */
  removeByDomain(domain: string): void {
    const drop = this.items.filter((i) => i.outletDomain === domain).map((i) => i.canonicalUrl);
    if (drop.length === 0) return;
    this.items.splice(0, this.items.length, ...this.items.filter((i) => i.outletDomain !== domain));
    this.wall.removeTiles(drop);
    this.opts.onItemsChanged?.(this.items);
    log.info("outlet tiles removed", { domain, dropped: drop.length, total: this.items.length });
  }

  /** Re-sort the whole wall by score and drop stale tiles (user-confirmed). */
  reorderAll(): void {
    const maxAge = getConfig().cache.maxItemAgeMs;
    const fresh = this.items.filter((i) => !isOlderThan(i.sourcePostCreatedAt, maxAge));
    fresh.sort((a, b) => b.score - a.score);
    this.items.splice(0, this.items.length, ...fresh);
    this.wall.paint(fresh);
    this.lastNotifiedAt = 0;
    this.opts.onItemsChanged?.(this.items);
    log.info("wall reordered", { tiles: fresh.length });
  }

  stop(): void {
    this.stopReconcile();
  }

  private startReconcile(): void {
    if (this.reconcileTimer) return;
    this.reconcileTimer = setInterval(() => {
      const swaps = this.orderer.swapCandidates(
        this.items,
        this.wall.orderRanks(),
        this.wall.frozenUrls(),
        getConfig().progressive.RECONCILE_CAP,
      );
      if (swaps.length > 0) {
        this.wall.reconcile(this.orderer.globalRank(this.items), swaps);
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
    const count = this.items.length;
    if (count < REORDER_MIN_ITEMS) return;

    const uiRank = this.wall.orderRanks();
    const globalRank = this.orderer.globalRank(this.items);
    const maxAge = getConfig().cache.maxItemAgeMs;
    let total = 0;
    for (const item of this.items) {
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
