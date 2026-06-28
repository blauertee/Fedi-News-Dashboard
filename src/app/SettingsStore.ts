import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import { type FeedKnobs, DEFAULT_FEED_KNOBS } from "../config/settings.js";
import { createLogger } from "../util/log.js";

const log = createLogger("settings");

const FEED_KEY = "feedKnobs";

/**
 * Loads and persists user-editable settings in the portable PROFILE tier,
 * falling back to the defaults in `config/settings.ts`. Currently just the feed
 * knobs; more settings slot in the same way.
 */
export class SettingsStore {
  private feed: FeedKnobs = { ...DEFAULT_FEED_KNOBS };

  constructor(private readonly storage: StorageFacade) {}

  /** Hydrate from PROFILE; call once before reading. */
  async load(): Promise<void> {
    const saved = await this.storage.get<Partial<FeedKnobs>>("PROFILE", FEED_KEY);
    if (saved) this.feed = { ...DEFAULT_FEED_KNOBS, ...saved };
    log.debug("settings loaded", this.feed);
  }

  get feedKnobs(): FeedKnobs {
    return this.feed;
  }

  async setMinTimeWindowMs(ms: number): Promise<void> {
    this.feed = { ...this.feed, MIN_TIME_WINDOW_MS: Math.max(0, Math.round(ms)) };
    await this.storage.set("PROFILE", FEED_KEY, this.feed);
    log.info("min time window saved", { ms: this.feed.MIN_TIME_WINDOW_MS });
  }
}
