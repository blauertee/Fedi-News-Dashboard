import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import { WALL_FILTER } from "../platform/storage/keys.js";
import { asWallFilter, type WallFilter } from "../ui/wallLogic.js";
import { getConfig } from "../config/Config.js";
import { createLogger } from "../util/log.js";

// Key + revision live in the shared registry (the profile export needs them too).
const { key: KEY, rev: REVISION } = WALL_FILTER;

const log = createLogger("wall-filter");

/**
 * The header's All / Articles / Videos choice, remembered on this device in the
 * PROFILE tier (a lasting preference: kept on a "keep my settings" logout,
 * exported with the profile). Starts at `ui.wallFilter.defaultFilter`.
 */
export class WallFilterStore {
  constructor(private readonly storage: StorageFacade) {}

  async load(): Promise<WallFilter> {
    const fallback = asWallFilter(getConfig().ui.wallFilter.defaultFilter);
    try {
      return asWallFilter(await this.storage.get<WallFilter>("PROFILE", KEY, REVISION), fallback);
    } catch (err) {
      log.warn("wall filter unreadable; using the default", err);
      return fallback;
    }
  }

  async save(filter: WallFilter): Promise<void> {
    await this.storage.set("PROFILE", KEY, filter, REVISION);
    log.info("wall filter saved", { filter });
  }
}
