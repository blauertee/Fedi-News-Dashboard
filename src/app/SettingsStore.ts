import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import {
  type FeedKnobs,
  type ProgressiveKnobs,
  DEFAULT_FEED_KNOBS,
  DEFAULT_PROGRESSIVE_KNOBS,
} from "../config/settings.js";
import { createLogger } from "../util/log.js";

const log = createLogger("settings");

const FEED_KEY = "feedKnobs";
const PROGRESSIVE_KEY = "progressiveKnobs";

/**
 * Loads and persists user-editable settings in the portable PROFILE tier,
 * falling back to the defaults in `config/settings.ts`. More settings slot in
 * the same way.
 */
export class SettingsStore {
  private feed: FeedKnobs = { ...DEFAULT_FEED_KNOBS };
  private progressive: ProgressiveKnobs = { ...DEFAULT_PROGRESSIVE_KNOBS };

  constructor(private readonly storage: StorageFacade) {}

  /** Hydrate from PROFILE; call once before reading. */
  async load(): Promise<void> {
    const feed = await this.storage.get<Partial<FeedKnobs>>("PROFILE", FEED_KEY);
    if (feed) this.feed = { ...DEFAULT_FEED_KNOBS, ...feed };
    const prog = await this.storage.get<Partial<ProgressiveKnobs>>("PROFILE", PROGRESSIVE_KEY);
    if (prog) this.progressive = { ...DEFAULT_PROGRESSIVE_KNOBS, ...prog };
    log.debug("settings loaded", { feed: this.feed, progressive: this.progressive });
  }

  get feedKnobs(): FeedKnobs {
    return this.feed;
  }

  get progressiveKnobs(): ProgressiveKnobs {
    return this.progressive;
  }

  async setMinTimeWindowMs(ms: number): Promise<void> {
    this.feed = { ...this.feed, MIN_TIME_WINDOW_MS: Math.max(0, Math.round(ms)) };
    await this.storage.set("PROFILE", FEED_KEY, this.feed);
    log.info("min time window saved", { ms: this.feed.MIN_TIME_WINDOW_MS });
  }

  async setFirstPaintFraction(fraction: number): Promise<void> {
    const clamped = Math.min(1, Math.max(0.05, fraction));
    this.progressive = { ...this.progressive, FIRST_PAINT_FRACTION: clamped };
    await this.storage.set("PROFILE", PROGRESSIVE_KEY, this.progressive);
    log.info("first-paint fraction saved", { fraction: clamped });
  }

  async setReconcileIntervalMs(ms: number): Promise<void> {
    const clamped = Math.max(1000, Math.round(ms));
    this.progressive = { ...this.progressive, RECONCILE_INTERVAL_MS: clamped };
    await this.storage.set("PROFILE", PROGRESSIVE_KEY, this.progressive);
    log.info("reconcile interval saved", { ms: clamped });
  }
}
