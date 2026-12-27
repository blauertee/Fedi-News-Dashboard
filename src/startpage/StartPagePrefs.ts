import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import { READER_VIEW, READING_SIZE, SIMPLE_MODE, WEATHER_PLACE } from "../platform/storage/keys.js";
import { getConfig } from "../config/Config.js";
import { createLogger } from "../util/log.js";
import { isWeatherPlace, type WeatherPlace } from "./weather/weather.js";

const log = createLogger("start-page");

/**
 * The start page's small settings, one PROFILE key each (all exported with the
 * settings file). Read from storage at call time — no copy is kept — so every
 * tab, the opener and the background always see the current choice, and a value
 * that isn't valid reads as "not set".
 */
export class StartPagePrefs {
  constructor(private readonly storage: StorageFacade) {}

  /** The town for the weather glance; null = weather is off. */
  async weatherPlace(): Promise<WeatherPlace | null> {
    const v = await this.storage.get<unknown>("PROFILE", WEATHER_PLACE.key, WEATHER_PLACE.rev);
    return isWeatherPlace(v) ? v : null;
  }

  setWeatherPlace(place: WeatherPlace | null): Promise<void> {
    return place
      ? this.save(WEATHER_PLACE, place)
      : this.storage.delete("PROFILE", WEATHER_PLACE.key);
  }

  /** "Open articles in reader view" — on unless switched off. */
  async readerView(): Promise<boolean> {
    return (await this.storage.get<unknown>("PROFILE", READER_VIEW.key, READER_VIEW.rev)) !== false;
  }

  setReaderView(on: boolean): Promise<void> {
    return this.save(READER_VIEW, on);
  }

  /** Text size of the app's reading view: a place in `reader.view.textSizes`. */
  async readingSize(): Promise<number> {
    const v = await this.storage.get<unknown>("PROFILE", READING_SIZE.key, READING_SIZE.rev);
    return isReadingSize(v) ? v : getConfig().reader.view.defaultSize;
  }

  setReadingSize(size: number): Promise<void> {
    return this.save(READING_SIZE, size);
  }

  /** Simple mode: the plain page, chosen as the last setup step. */
  async simpleMode(): Promise<boolean> {
    return (await this.storage.get<unknown>("PROFILE", SIMPLE_MODE.key, SIMPLE_MODE.rev)) === true;
  }

  setSimpleMode(on: boolean): Promise<void> {
    return this.save(SIMPLE_MODE, on);
  }

  private async save(slot: { key: string; rev: number }, value: unknown): Promise<void> {
    await this.storage.set("PROFILE", slot.key, value, slot.rev);
    log.info("start page setting saved", { key: slot.key });
  }
}

export function isReadingSize(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= 0 && v < getConfig().reader.view.textSizes.length;
}
