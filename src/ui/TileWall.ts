import type { NewsItem } from "../domain/models.js";
import { Tile, type TileActions } from "./Tile.js";
import { getStrings, format } from "../lang/Strings.js";
import { getConfig } from "../config/Config.js";
import { escapeHtml } from "../util/url.js";

/**
 * The CSS-grid tile wall. The Dashboard gates the first paint, then appends
 * late arrivals to the tail and periodically asks for a gentle reconcile toward
 * ranked order — so the visible region never reshuffles on its own (README
 * "Progressive loading & ordering"). Stable layout comes from the CSS.
 *
 * Reordering and removal never *move* DOM nodes (which would reflow the grid and
 * make the whole wall wiggle). Instead the slots stay put and their **content**
 * is swapped, animated as a CSS3 Y-axis card flip: the involved tiles appear to
 * turn around and reveal the new item on their backside.
 */
export class TileWall {
  private readonly tiles = new Map<string, Tile>();
  /** Canonical URLs whose tile is mid-flip (skip re-animating them this tick). */
  private readonly flipping = new Set<string>();

  constructor(
    private readonly container: HTMLElement,
    private readonly actions: TileActions,
  ) {}

  /** Loading state with progress, shown until the first batch is painted. */
  showLoading(done: number, total: number): void {
    const s = getStrings().tileWall;
    const label = total > 0 ? format(s.loadingProgress, { done, total }) : s.loading;
    this.container.innerHTML = `
      <div class="loading">
        <div class="loading__spinner" aria-hidden="true"></div>
        <p class="loading__label">${label}</p>
      </div>`;
  }

  /** Replace the wall with an empty-state message (no matching items). */
  showEmpty(): void {
    this.container.innerHTML = `<p class="tile-wall__empty">${escapeHtml(getStrings().tileWall.empty)}</p>`;
  }

  /** Paint the first sorted batch, replacing the loading state. */
  paint(items: NewsItem[]): void {
    this.container.innerHTML = "";
    this.tiles.clear();
    this.flipping.clear();
    for (const item of items) this.addTile(item);
  }

  /** Append one late-arriving item to the tail (or update if already present). */
  append(item: NewsItem): void {
    const existing = this.tiles.get(item.canonicalUrl);
    if (existing) {
      existing.update(item);
      return;
    }
    this.addTile(item);
  }

  /** Whether `url` is currently rendered as a tile (vs held in the Dashboard reserve). */
  has(url: string): boolean {
    return this.tiles.has(url);
  }

  get size(): number {
    return this.tiles.size;
  }

  /** Total grid cells, including empty placeholders left by dismissals. */
  get slotCount(): number {
    return this.container.children.length;
  }

  hasPlaceholder(): boolean {
    return this.container.querySelector(".tile--placeholder") !== null;
  }

  isEmpty(): boolean {
    return this.tiles.size === 0;
  }

  /**
   * Replace a dismissed tile's slot in place with a new item (the best reserve
   * item flipping in), animated as a card flip. The slot's DOM node stays put, so
   * nothing around it shifts.
   */
  replaceTile(oldUrl: string, item: NewsItem): void {
    const tile = this.tiles.get(oldUrl);
    if (!tile) return;
    this.tiles.delete(oldUrl);
    this.flipping.delete(oldUrl);
    this.tiles.set(item.canonicalUrl, tile);
    this.flipReveal(tile, item);
  }

  /**
   * Blank a dismissed tile's slot (reserve exhausted): swap the node for an empty
   * placeholder cell that still occupies the grid slot, so no other tile moves.
   */
  emptySlot(oldUrl: string): void {
    const tile = this.tiles.get(oldUrl);
    if (!tile) return;
    this.tiles.delete(oldUrl);
    this.flipping.delete(oldUrl);
    const placeholder = document.createElement("article");
    placeholder.className = "tile tile--placeholder";
    this.container.replaceChild(placeholder, tile.element);
    this.swingIn(placeholder);
  }

  /** Turn the first empty placeholder back into a real tile (in place). */
  fillPlaceholder(item: NewsItem): boolean {
    const placeholder = this.container.querySelector<HTMLElement>(".tile--placeholder");
    if (!placeholder) return false;
    const tile = this.makeTile(item);
    this.container.replaceChild(tile.element, placeholder);
    this.tiles.set(item.canonicalUrl, tile);
    this.swingIn(tile.element);
    return true;
  }

  /** Current DOM order: url -> index. */
  orderRanks(): Map<string, number> {
    const map = new Map<string, number>();
    let i = 0;
    for (const child of Array.from(this.container.children)) {
      const url = (child as HTMLElement).dataset["url"];
      if (url) map.set(url, i++);
    }
    return map;
  }

  /** Tiles to leave put during reconciliation (currently hovered). */
  frozenUrls(): Set<string> {
    const frozen = new Set<string>();
    const hovered = this.container.querySelector<HTMLElement>(".tile:hover");
    const url = hovered?.dataset["url"];
    if (url) frozen.add(url);
    return frozen;
  }

  /**
   * Converge toward ranked order by swapping the *content* of each diverged tile
   * with whatever currently occupies its target slot — a pairwise card flip, no
   * node movement, so the grid never reflows. The passed-in urls are the capped,
   * non-frozen, most-diverged set.
   */
  reconcile(globalRank: Map<string, number>, swapUrls: string[]): void {
    for (const url of swapUrls) {
      if (!this.tiles.has(url)) continue;
      const children = this.container.children;
      const targetIdx = Math.min(globalRank.get(url) ?? 0, children.length - 1);
      const targetUrl = (children[targetIdx] as HTMLElement | undefined)?.dataset["url"];
      if (!targetUrl || targetUrl === url) continue;
      this.flipSwap(url, targetUrl);
    }
  }

  /** Swap the content of two slots in place, each animated as a card flip. */
  private flipSwap(urlA: string, urlB: string): void {
    const tileA = this.tiles.get(urlA);
    const tileB = this.tiles.get(urlB);
    if (!tileA || !tileB || tileA === tileB) return;
    if (this.flipping.has(urlA) || this.flipping.has(urlB)) return;
    const itemA = tileA.newsItem;
    const itemB = tileB.newsItem;
    // Re-key first so the map stays consistent the instant content swaps.
    this.tiles.set(urlA, tileB);
    this.tiles.set(urlB, tileA);
    this.flipReveal(tileA, itemB);
    this.flipReveal(tileB, itemA);
  }

  /**
   * Show `item` in `tile`, swinging it in around the Y-axis from edge-on so the
   * new content reads as the tile's backside turning into view. Logical state
   * (rendered item + `dataset.url`) updates synchronously; only the visual
   * rotation is deferred, so `orderRanks()` is always correct.
   */
  private flipReveal(tile: Tile, item: NewsItem): void {
    tile.update(item);
    tile.element.dataset["url"] = item.canonicalUrl;
    const url = item.canonicalUrl;
    this.flipping.add(url);
    this.swingIn(tile.element, () => this.flipping.delete(url));
  }

  /** The raw Y-axis swing-in animation on a bare element (content already set). */
  private swingIn(el: HTMLElement, onDone?: () => void): void {
    if (prefersReducedMotion()) {
      onDone?.();
      return;
    }
    const dur = getConfig().ui.tile.flipDurationMs;
    el.style.transition = "none";
    el.style.transform = flipTransform(90);
    void el.offsetWidth; // force the edge-on start to stick before transitioning back
    el.style.transition = `transform ${dur}ms ease-out`;
    el.style.transform = flipTransform(0);
    el.addEventListener(
      "transitionend",
      () => {
        el.style.transition = "";
        el.style.transform = "";
        onDone?.();
      },
      { once: true },
    );
  }

  /** Build a wired tile (dataset + open-on-click) without inserting it. */
  private makeTile(item: NewsItem): Tile {
    const tile = new Tile(item, this.actions);
    tile.element.dataset["url"] = item.canonicalUrl;
    tile.element.addEventListener("click", () => {
      this.actions.onOpen(tile.newsItem);
      this.actions.onOpenExternal(tile.newsItem.canonicalUrl);
    });
    return tile;
  }

  private addTile(item: NewsItem): void {
    const tile = this.makeTile(item);
    this.tiles.set(item.canonicalUrl, tile);
    this.container.appendChild(tile.element);
  }
}

/**
 * Compose the flip rotation with the tile's current scale so a hovered tile
 * stays large. The scale comes from the `--tile-scale` custom property that the
 * stylesheet sets on `.tile:hover` (and neutralises on touch), so the hover
 * factor lives in CSS only.
 */
function flipTransform(deg: number): string {
  return `scale(var(--tile-scale, 1)) rotateY(${deg}deg)`;
}

function prefersReducedMotion(): boolean {
  return (
    typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}
