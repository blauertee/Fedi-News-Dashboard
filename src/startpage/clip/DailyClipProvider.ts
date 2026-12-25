import type { DailyClipConfig } from "../../config/Config.js";
import type { DailyClip } from "./dailyClip.js";

/**
 * Where an edition of a clip comes from. `PodcastClipProvider` reads any
 * outlet's video podcast feed, so another programme with one is a config entry;
 * a service with its own interface would be another class behind this.
 */
export interface DailyClipProvider {
  /** The newest playable edition (without `posterData`), or null if there is none. Throws `AppError`s. */
  latest(clip: DailyClipConfig): Promise<DailyClip | null>;
}
