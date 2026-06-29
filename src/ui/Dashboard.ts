import type { Pipeline } from "../pipeline/Pipeline.js";
import type { NewsItem } from "../domain/models.js";
import { TileWall } from "./TileWall.js";
import { ProgressiveOrderer } from "./ProgressiveOrderer.js";
import { getConfig } from "../config/Config.js";
import { createLogger } from "../util/log.js";

const log = createLogger("dashboard");

export interface ProgressiveOptions {
  /** Paint once this fraction (0–1) of candidates have settled. */
  fraction: number;
  /** Reconcile-tick interval, ms. */
  reconcileMs: number;
  /** Paint anyway after this long, even below the fraction. */
  timeoutMs: number;
}

/**
 * Top-level view controller. Gates the first paint on a fraction of enrichment
 * (or a timeout), paints that batch, then appends late arrivals and runs a
 * gentle reconcile loop so the wall converges on ranked order without
 * reshuffling under the user. Nothing is painted before enrichment, so pruned
 * candidates never appear.
 */
export class Dashboard {
  private readonly wall: TileWall;
  private readonly orderer = new ProgressiveOrderer();
  private readonly items: NewsItem[] = [];
  private reconcileTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    root: HTMLElement,
    private readonly pipeline: Pipeline,
    private readonly opts: ProgressiveOptions,
  ) {
    const container = root.querySelector<HTMLElement>("#tile-wall");
    if (!container) throw new Error("#tile-wall element not found");
    this.wall = new TileWall(container);
  }

  /** Final items currently held (first paint + late arrivals). Read by debug. */
  get currentItems(): NewsItem[] {
    return this.items;
  }

  async start(): Promise<void> {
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

    for await (const event of this.pipeline.run()) {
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
    this.stopReconcile();
    log.info("run complete", { tiles: this.wall.size });
    if (this.wall.isEmpty()) this.wall.showEmpty();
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
    }, this.opts.reconcileMs);
  }

  private stopReconcile(): void {
    if (this.reconcileTimer) {
      clearInterval(this.reconcileTimer);
      this.reconcileTimer = null;
    }
  }
}
