import type { Pipeline } from "../pipeline/Pipeline.js";
import { TileWall } from "./TileWall.js";
import { createLogger } from "../util/log.js";

const log = createLogger("dashboard");

/**
 * Top-level view controller. Drives the pipeline into the tile wall: skeleton
 * first paint, then upsert each NewsItem as it streams in.
 */
export class Dashboard {
  private readonly wall: TileWall;

  constructor(root: HTMLElement, private readonly pipeline: Pipeline) {
    const container = root.querySelector<HTMLElement>("#tile-wall");
    if (!container) throw new Error("#tile-wall element not found");
    this.wall = new TileWall(container);
  }

  async start(): Promise<void> {
    this.wall.showSkeleton();
    let count = 0;
    for await (const item of this.pipeline.run()) {
      this.wall.upsert(item);
      count++;
    }
    log.info("wall populated", { tiles: count });
    if (count === 0) this.wall.showEmpty();
  }
}
