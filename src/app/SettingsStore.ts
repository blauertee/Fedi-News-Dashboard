import { MAX_TIMER_MS } from "../util/timer.js";
import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import type { FeedSource } from "../mastodon/MastodonApi.js";
import type { FeedKnobs, ProgressiveKnobs } from "../config/settings.js";
import { getConfig } from "../config/Config.js";
import { createLogger } from "../util/log.js";
import { BACKGROUND_REFRESH, FEED_KNOBS, FEED_SOURCE, PROGRESSIVE_KNOBS } from "../platform/storage/keys.js";

const log = createLogger("settings");

// Keys + revisions live in the shared registry (the profile export needs them
// too); bump the matching revision there when a knob/source shape changes.
const { key: FEED_KEY, rev: FEED_REV } = FEED_KNOBS;
const { key: PROGRESSIVE_KEY, rev: PROGRESSIVE_REV } = PROGRESSIVE_KNOBS;
const { key: FEED_SOURCE_KEY, rev: FEED_SOURCE_REV } = FEED_SOURCE;
const { key: BACKGROUND_KEY, rev: BACKGROUND_REV } = BACKGROUND_REFRESH;

/**
 * Loads and persists user-editable settings in the portable PROFILE tier,
 * falling back to the defaults in `config/settings.ts`. More settings slot in
 * the same way.
 */
export class SettingsStore {
  private feed: FeedKnobs = defaultFeedKnobs();
  private progressive: ProgressiveKnobs = defaultProgressiveKnobs();
  private source: FeedSource = { kind: "home" };
  private background = true;

  constructor(private readonly storage: StorageFacade) {}

  /** Hydrate from PROFILE; call once before reading. */
  async load(): Promise<void> {
    const feed = await this.storage.get<Partial<FeedKnobs>>("PROFILE", FEED_KEY, FEED_REV);
    if (feed) this.feed = { ...defaultFeedKnobs(), ...feed };
    const prog = await this.storage.get<Partial<ProgressiveKnobs>>("PROFILE", PROGRESSIVE_KEY, PROGRESSIVE_REV);
    if (prog) this.progressive = { ...defaultProgressiveKnobs(), ...prog };
    const source = await this.storage.get<FeedSource>("PROFILE", FEED_SOURCE_KEY, FEED_SOURCE_REV);
    if (source && (source.kind === "home" || source.kind === "list")) this.source = source;
    const background = await this.storage.get<boolean>("PROFILE", BACKGROUND_KEY, BACKGROUND_REV);
    if (typeof background === "boolean") this.background = background;
    log.debug("settings loaded", {
      feed: this.feed,
      progressive: this.progressive,
      source: this.source,
    });
  }

  get feedKnobs(): FeedKnobs {
    return this.feed;
  }

  get progressiveKnobs(): ProgressiveKnobs {
    return this.progressive;
  }

  /** The chosen feed source — the home timeline or a specific list. */
  get feedSource(): FeedSource {
    return this.source;
  }

  /** Whether the extension background may refresh the wall (default on). */
  get backgroundRefresh(): boolean {
    return this.background;
  }

  async setBackgroundRefresh(enabled: boolean): Promise<void> {
    this.background = enabled;
    await this.storage.set("PROFILE", BACKGROUND_KEY, enabled, BACKGROUND_REV);
    log.info("background refresh saved", { enabled });
  }

  /** Persist the feed source; takes effect on the next dashboard load. */
  async setFeedSource(source: FeedSource): Promise<void> {
    this.source = source;
    await this.storage.set("PROFILE", FEED_SOURCE_KEY, source, FEED_SOURCE_REV);
    log.info("feed source saved", { source });
  }

  /**
   * Back to the home timeline — on logout, since a list id belongs to the
   * account that owns the list and means nothing to the next one.
   */
  async resetFeedSource(): Promise<void> {
    this.source = { kind: "home" };
    await this.storage.delete("PROFILE", FEED_SOURCE_KEY);
  }

  async setMinTimeWindowMs(ms: number): Promise<void> {
    this.feed = { ...this.feed, MIN_TIME_WINDOW_MS: Math.max(0, Math.round(ms)) };
    await this.storage.set("PROFILE", FEED_KEY, this.feed, FEED_REV);
    log.info("min time window saved", { ms: this.feed.MIN_TIME_WINDOW_MS });
  }

  async setFirstPaintFraction(fraction: number): Promise<void> {
    const minFraction = getConfig().progressive.FIRST_PAINT_FRACTION_MIN;
    const clamped = Math.min(1, Math.max(minFraction, fraction));
    this.progressive = { ...this.progressive, FIRST_PAINT_FRACTION: clamped };
    await this.storage.set("PROFILE", PROGRESSIVE_KEY, this.progressive, PROGRESSIVE_REV);
    log.info("first-paint fraction saved", { fraction: clamped });
  }

  async setReconcileIntervalMs(ms: number): Promise<void> {
    const minMs = getConfig().progressive.RECONCILE_INTERVAL_MIN_MS;
    const clamped = Math.min(MAX_TIMER_MS, Math.max(minMs, Math.round(ms)));
    this.progressive = { ...this.progressive, RECONCILE_INTERVAL_MS: clamped };
    await this.storage.set("PROFILE", PROGRESSIVE_KEY, this.progressive, PROGRESSIVE_REV);
    log.info("reconcile interval saved", { ms: clamped });
  }

  /** Background refresh cadence; 0 disables. Takes effect on the next save tick. */
  async setRefreshIntervalMs(ms: number): Promise<void> {
    const minMs = getConfig().progressive.REFRESH_INTERVAL_MIN_MS;
    const clamped = ms <= 0 ? 0 : Math.min(MAX_TIMER_MS, Math.max(minMs, Math.round(ms)));
    this.progressive = { ...this.progressive, REFRESH_INTERVAL_MS: clamped };
    await this.storage.set("PROFILE", PROGRESSIVE_KEY, this.progressive, PROGRESSIVE_REV);
    log.info("refresh interval saved", { ms: clamped });
  }
}

/** A fresh copy of the feed-knob defaults from config. */
function defaultFeedKnobs(): FeedKnobs {
  return { ...getConfig().feed };
}

/** The user-editable progressive-knob defaults (the persisted subset only). */
function defaultProgressiveKnobs(): ProgressiveKnobs {
  const { FIRST_PAINT_FRACTION, RECONCILE_INTERVAL_MS, REFRESH_INTERVAL_MS } =
    getConfig().progressive;
  return { FIRST_PAINT_FRACTION, RECONCILE_INTERVAL_MS, REFRESH_INTERVAL_MS };
}
