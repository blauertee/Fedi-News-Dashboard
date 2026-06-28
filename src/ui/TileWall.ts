import type { NewsItem } from "../domain/models.js";
import { Tile } from "./Tile.js";
import { Skeleton } from "./Skeleton.js";

/**
 * The CSS-grid tile wall. Appends, never inserts, so the visible region never
 * reorders under the user; late higher-ranked items land in the tail (gentle
 * reconciliation via ProgressiveOrderer is a later step). Stable layout comes
 * from the CSS (fixed-aspect tiles, content-visibility, scroll anchoring).
 */
export class TileWall {
  private readonly tiles = new Map<string, Tile>();

  constructor(private readonly container: HTMLElement) {}

  showSkeleton(): void {
    Skeleton.fill(this.container);
  }

  /** Replace the wall with an empty-state message (no matching items). */
  showEmpty(): void {
    this.container.innerHTML =
      '<p class="tile-wall__empty">No news articles or videos in your timeline yet.</p>';
  }

  /** Remove a tile (e.g. enrichment pruned it as not-an-article). */
  remove(url: string): void {
    const tile = this.tiles.get(url);
    if (!tile) return;
    tile.element.remove();
    this.tiles.delete(url);
  }

  get size(): number {
    return this.tiles.size;
  }

  isEmpty(): boolean {
    return this.tiles.size === 0;
  }

  /** Add a new tile (clearing skeletons on the first real one) or upgrade an existing one. */
  upsert(item: NewsItem): void {
    const existing = this.tiles.get(item.canonicalUrl);
    if (existing) {
      existing.update(item);
      return;
    }

    if (this.tiles.size === 0) this.container.innerHTML = "";
    const tile = new Tile(item);
    tile.element.addEventListener("click", () => {
      window.open(item.canonicalUrl, "_blank", "noopener");
    });
    this.tiles.set(item.canonicalUrl, tile);
    this.container.appendChild(tile.element);
  }
}
