import type { StorageFacade } from "../../platform/storage/StorageFacade.js";
import type { DataConsent } from "../../platform/ext/DataConsent.js";
import type { StartPagePrefs } from "../StartPagePrefs.js";
import type { WeatherProvider } from "./WeatherProvider.js";
import { DueCache } from "../DueCache.js";
import { toAppError } from "../../platform/net/NetErrors.js";
import { forecastView, type ForecastView } from "./forecastView.js";
import { coarsePlace, glanceOf, type WeatherGlance, type WeatherPlace, type WeatherReport } from "./weather.js";
import { getConfig } from "../../config/Config.js";
import { createLogger } from "../../util/log.js";

const log = createLogger("weather");

const CACHE_KEY = "weather";
/** Bump when `WeatherReport` or the cache entry changes shape. */
const CACHE_REV = 2;

/** Off (no town), on, or on but not allowed to send the town's position (Firefox's consent). */
export type WeatherState = "off" | "on" | "needsConsent";

/**
 * The weather glance: off until someone enters a town. The town is looked up
 * once, on their click; after that a forecast for the *rounded* position is
 * fetched inside the refresh cycle when due (`refreshIfDue`), and the page only
 * ever reads the cached one (`glance`, and `forecast` for the view behind it).
 */
export class WeatherService {
  private readonly cache: DueCache<WeatherReport>;
  private readonly now: () => number;

  constructor(
    private readonly deps: {
      storage: StorageFacade;
      prefs: StartPagePrefs;
      provider: WeatherProvider;
      consent: DataConsent;
      now?: () => number;
    },
  ) {
    this.now = deps.now ?? Date.now;
    this.cache = new DueCache(deps.storage, CACHE_KEY, CACHE_REV, this.now);
  }

  get attributionUrl(): string {
    return this.deps.provider.attributionUrl;
  }

  async state(): Promise<WeatherState> {
    if (!(await this.deps.prefs.weatherPlace())) return "off";
    return (await this.deps.consent.granted()) ? "on" : "needsConsent";
  }

  /**
   * Look a town up. Resolves null if the person refused to let the browser add-on
   * send it (Firefox asks the first time). Must be called straight from the
   * click handler — the browser's question needs the click. Network.
   */
  async searchPlaces(query: string, language: string): Promise<WeatherPlace[] | null> {
    const name = query.trim();
    // Nothing to send: nothing to ask permission for.
    if (name.length < getConfig().startPage.weather.minQueryChars) return [];
    // No await before the request (user-gesture rule).
    if (!(await this.deps.consent.request())) return null;
    return this.deps.provider.searchPlaces(name, language);
  }

  /** Ask for the consent again (a loaded settings file brings a town, not the consent). From a click. */
  requestConsent(): Promise<boolean> {
    return this.deps.consent.request();
  }

  /**
   * The person confirmed a match: weather is on. Fetches the first forecast right
   * away (also when an attempt just failed — this is a click); false if the
   * service didn't answer, then the refresh cycle keeps trying.
   */
  async choosePlace(place: WeatherPlace): Promise<boolean> {
    await this.deps.prefs.setWeatherPlace(coarsePlace(place));
    await this.cache.clear();
    return this.refreshIfDue();
  }

  /** Weather off; nothing about the town is kept. */
  async turnOff(): Promise<void> {
    await this.deps.prefs.setWeatherPlace(null);
    await this.cache.clear();
  }

  /** What to show now — from storage, never the network. Null: off, or nothing usable cached. */
  glance(): Promise<WeatherGlance | null> {
    return this.fromCache(glanceOf);
  }

  /** The same at length, for the view behind the glance; also from storage only. */
  forecast(): Promise<ForecastView | null> {
    return this.fromCache(forecastView);
  }

  private async fromCache<T>(show: (place: WeatherPlace, report: WeatherReport, fetchedAt: number, now: number) => T | null): Promise<T | null> {
    const place = await this.deps.prefs.weatherPlace();
    const cached = place && (await this.cache.read(subjectOf(place)));
    return cached ? show(place, cached.value, cached.fetchedAt, this.now()) : null;
  }

  /** Fetch a forecast if weather is on and one is due. Never throws; true if a new one was stored. */
  async refreshIfDue(signal?: AbortSignal): Promise<boolean> {
    const { cacheTtlMs, negativeCacheTtlMs } = getConfig().startPage.weather;
    const place = await this.deps.prefs.weatherPlace();
    if (!place || !(await this.deps.consent.granted())) return false;
    const subject = subjectOf(place);
    if (signal?.aborted || !(await this.cache.isDue(subject, cacheTtlMs, negativeCacheTtlMs))) return false;
    let report: WeatherReport | null = null;
    let reached = true;
    try {
      report = await this.deps.provider.forecast(place);
    } catch (err) {
      // Without a connection — the computer has just woken up — nobody was asked: the next refresh may.
      reached = toAppError(err).kind !== "network";
      log.info("no forecast this time", String(err));
    }
    // Switched off or moved while we asked: this answer is nobody's.
    const still = await this.deps.prefs.weatherPlace();
    if (signal?.aborted || !still || subjectOf(still) !== subject) return false;
    if (report) await this.cache.store(subject, report);
    else if (reached) await this.cache.storeFailure(subject);
    return report !== null;
  }
}

function subjectOf(place: WeatherPlace): string {
  return `${place.lat},${place.lon}`;
}
