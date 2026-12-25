import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import { DAILY_CLIP, HELPER_NAME, READER_VIEW, SIMPLE_MODE, WEATHER_PLACE } from "../platform/storage/keys.js";
import { getConfig } from "../config/Config.js";
import { createLogger } from "../util/log.js";
import { tidyText, isTidyText } from "./text.js";
import { isWeatherPlace, type WeatherPlace } from "./weather/weather.js";

const log = createLogger("start-page");

/** The stored value of "no daily clip, and don't suggest one". */
export const CLIP_OFF = "off";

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

  /** The pinned clip's id, `CLIP_OFF`, or null if never decided (then Settings may suggest one). */
  async dailyClip(): Promise<string | null> {
    const v = await this.storage.get<unknown>("PROFILE", DAILY_CLIP.key, DAILY_CLIP.rev);
    return isDailyClipChoice(v) ? v : null;
  }

  setDailyClip(choice: string): Promise<void> {
    return this.save(DAILY_CLIP, choice);
  }

  /** "Open articles in reader view" — on unless switched off. */
  async readerView(): Promise<boolean> {
    return (await this.storage.get<unknown>("PROFILE", READER_VIEW.key, READER_VIEW.rev)) !== false;
  }

  setReaderView(on: boolean): Promise<void> {
    return this.save(READER_VIEW, on);
  }

  /** The name of the person who looks after this page; "" if none was given. */
  async helperName(): Promise<string> {
    const v = await this.storage.get<unknown>("PROFILE", HELPER_NAME.key, HELPER_NAME.rev);
    return isHelperName(v) ? v : "";
  }

  /** Saves the tidied name (empty clears it) and returns what was saved. */
  async setHelperName(raw: string): Promise<string> {
    const name = tidyText(raw, getConfig().startPage.plainStatus.maxHelperNameChars);
    if (name) await this.save(HELPER_NAME, name);
    else await this.storage.delete("PROFILE", HELPER_NAME.key);
    return name;
  }

  /** Simple mode: the plain page for the reader, chosen by the helper as the last setup step. */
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

/** A configured clip or "off". */
function isDailyClipChoice(v: unknown): v is string {
  return v === CLIP_OFF || getConfig().startPage.dailyClip.clips.some((c) => c.id === v);
}

/**
 * The check for an imported settings file: any clip id. One this version
 * doesn't have reads as "never decided" — no reason to refuse the whole file.
 */
export function isDailyClipId(v: unknown): v is string {
  return typeof v === "string" && /^[\w-]{1,40}$/.test(v);
}

export function isHelperName(v: unknown): v is string {
  return isTidyText(v, getConfig().startPage.plainStatus.maxHelperNameChars);
}
