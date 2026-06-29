import type { NewsItem } from "../domain/models.js";
import { Tile } from "./Tile.js";
import { getStrings, format } from "../lang/Strings.js";
import { escapeHtml } from "../util/url.js";

/**
 * The CSS-grid tile wall. The Dashboard gates the first paint, then appends
 * late arrivals to the tail and periodically asks for a gentle FLIP-reconcile
 * toward ranked order — so the visible region never reshuffles on its own
 * (README "Progressive loading & ordering"). Stable layout comes from the CSS.
 */
export class TileWall {
  private readonly tiles = new Map<string, Tile>();

  constructor(private readonly container: HTMLElement) {}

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

  /** Remove tiles by canonical URL (e.g. items aged out of the cache). */
  removeTiles(urls: Iterable<string>): void {
    for (const url of urls) {
      const tile = this.tiles.get(url);
      if (!tile) continue;
      tile.element.remove();
      this.tiles.delete(url);
    }
  }

  get size(): number {
    return this.tiles.size;
  }

  isEmpty(): boolean {
    return this.tiles.size === 0;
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
   * Move the given tiles toward their global-rank positions, animated with the
   * FLIP technique so the motion reads as intentional. Only the passed-in
   * (capped, non-frozen) tiles are repositioned; everything else just slides to
   * make room.
   */
  reconcile(globalRank: Map<string, number>, swapUrls: string[]): void {
    if (swapUrls.length === 0) return;

    // First: record every tile's current position.
    const first = new Map<string, DOMRect>();
    for (const [url, tile] of this.tiles) {
      first.set(url, tile.element.getBoundingClientRect());
    }

    // Move each swap tile to its target slot (lowest target rank first).
    const ordered = [...swapUrls].sort(
      (a, b) => (globalRank.get(a) ?? 0) - (globalRank.get(b) ?? 0),
    );
    for (const url of ordered) {
      const tile = this.tiles.get(url);
      if (!tile) continue;
      const target = Math.min(globalRank.get(url) ?? 0, this.container.children.length - 1);
      const ref = this.container.children[target];
      if (ref && ref !== tile.element) this.container.insertBefore(tile.element, ref);
      else this.container.appendChild(tile.element);
    }

    // Last + Invert + Play for every tile that actually moved.
    for (const [url, tile] of this.tiles) {
      const before = first.get(url);
      if (!before) continue;
      const after = tile.element.getBoundingClientRect();
      const dx = before.left - after.left;
      const dy = before.top - after.top;
      if (dx === 0 && dy === 0) continue;
      const el = tile.element;
      el.style.transition = "none";
      el.style.transform = `translate(${dx}px, ${dy}px)`;
      void el.offsetWidth; // force reflow so the inverted start sticks
      el.style.transition = "transform 0.3s ease";
      el.style.transform = "";
      el.addEventListener(
        "transitionend",
        () => {
          el.style.transition = "";
          el.style.transform = "";
        },
        { once: true },
      );
    }
  }

  private addTile(item: NewsItem): void {
    const tile = new Tile(item);
    tile.element.dataset["url"] = item.canonicalUrl;
    tile.element.addEventListener("click", () => {
      window.open(item.canonicalUrl, "_blank", "noopener");
    });
    this.tiles.set(item.canonicalUrl, tile);
    this.container.appendChild(tile.element);
  }
}
