import type { NewsItem } from "../domain/models.js";
import { byWallRank } from "./wallLogic.js";

/**
 * Tracks the three ranks per tile (score, UI rank, global rank) and decides
 * which few tiles to swap so the wall converges on correct order WITHOUT
 * reordering what the user is currently looking at (README "Three ranks per
 * tile"). UI rank deliberately lags global rank; the drift is the signal.
 */
export class ProgressiveOrderer {
  /** Global rank = position in wall order (by score; "Load older" items last). */
  globalRank(items: NewsItem[]): Map<string, number> {
    const sorted = [...items].sort(byWallRank);
    return new Map(sorted.map((item, index) => [item.canonicalUrl, index]));
  }

  /**
   * The few most-diverged tiles to FLIP-swap this tick, capped and excluding
   * anything frozen (hovered / open in the reader / in the visible region).
   */
  swapCandidates(
    items: NewsItem[],
    uiRank: Map<string, number>,
    frozen: Set<string>,
    cap: number,
  ): string[] {
    const global = this.globalRank(items);
    return items
      .filter((item) => !frozen.has(item.canonicalUrl))
      .map((item) => ({
        url: item.canonicalUrl,
        drift: Math.abs(
          (uiRank.get(item.canonicalUrl) ?? 0) -
            (global.get(item.canonicalUrl) ?? 0),
        ),
      }))
      .sort((a, b) => b.drift - a.drift)
      .slice(0, cap)
      .map((entry) => entry.url);
  }
}
