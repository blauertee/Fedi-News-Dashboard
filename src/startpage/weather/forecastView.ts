import { getConfig } from "../../config/Config.js";
import { localTime, noonOf } from "./localTime.js";
import { outlookOf, type Outlook } from "./outlook.js";
import { dateOf, highest, hourAt, isLikely, shownChance, summedUp, type WeatherCondition, type WeatherDay, type WeatherHour, type WeatherPlace, type WeatherReport } from "./weather.js";

/**
 * What the weather view shows (`ui/WeatherDialog.ts`), worked out from a cached
 * report: now, the next four parts of the day, the coming days, and one sentence.
 * No words in here, and no network. Pure.
 */

export const PARTS_OF_DAY = ["morning", "afternoon", "evening", "night"] as const;
export type PartOfDay = (typeof PARTS_OF_DAY)[number];

/** A part of the day, today's or tomorrow's. The night belongs to the evening before it. */
export interface Moment {
  part: PartOfDay;
  tomorrow: boolean;
}

export interface PartView extends Moment {
  /** What the afternoon reaches, how cold the night gets, the average of morning and evening. */
  temperature: number;
  condition: WeatherCondition;
  /** Drawn with the sun, not the moon. */
  isDay: boolean;
  /** Chance of rain or snow, 0..1; null: the provider doesn't say. */
  precipitation: number | null;
  /** km/h */
  gusts: number | null;
}

export interface DayView {
  /** Noon of that date on this device's clock, for the page's date formats. */
  at: number;
  /** Null: named by its weekday. */
  name: "today" | "tomorrow" | null;
  min: number;
  max: number;
  /** By day, as is the chance of rain… */
  condition: WeatherCondition;
  precipitation: number | null;
  /** …and that of the night after it, if it has to be said as well (`nightRain`). */
  night: number | null;
}

export interface ForecastView {
  placeName: string;
  now: {
    temperature: number;
    condition: WeatherCondition;
    isDay: boolean;
    /** Only when it differs enough to matter. */
    feelsLike: number | null;
  } | null;
  /** At most four, from the current one on: always about the next 24 hours. */
  parts: PartView[];
  days: DayView[];
  outlook: Outlook | null;
  fetchedAt: number;
  /** Older than a refresh cycle explains: say so. */
  isOld: boolean;
  /** Hours or days are missing: the next update brings them. */
  isPartial: boolean;
  /** The place, if its clocks differ from this device's now. */
  timeZone: string | null;
}

const HOUR_MS = 60 * 60 * 1000;

/** The view at `now`; null once the report no longer covers today. */
export function forecastView(place: WeatherPlace, report: WeatherReport, fetchedAt: number, now: number): ForecastView | null {
  const { view, feelsLikeFrom } = getConfig().startPage.weather;
  const { timeZone } = report;
  const local = localTime(now, timeZone);
  const today = report.days.findIndex((d) => dateOf(d, timeZone) === local.date);
  if (today < 0) return null;

  const hour = hourAt(report, now);
  const feelsLike = hour?.feelsLike ?? null;
  const parts = partsFrom(report.hours, timeZone, now);
  const tomorrow = localTime(report.days[today]!.start + 36 * HOUR_MS, timeZone).date;
  const days = report.days.slice(today, today + view.days).map((d): DayView => {
    const date = dateOf(d, timeZone);
    return {
      at: noonOf(date),
      name: date === local.date ? "today" : date === tomorrow ? "tomorrow" : null,
      min: d.min,
      max: d.max,
      condition: d.condition,
      precipitation: d.precipitation,
      night: nightRain(d),
    };
  });
  const own = localTime(now, null);
  return {
    placeName: place.name,
    now: hour && {
      temperature: hour.temperature,
      condition: hour.condition,
      isDay: hour.isDay,
      feelsLike: feelsLike !== null && Math.abs(feelsLike - hour.temperature) >= feelsLikeFrom ? feelsLike : null,
    },
    parts,
    days,
    outlook: outlookOf(hour, parts, days),
    fetchedAt,
    isOld: now - fetchedAt > view.oldAfterMs,
    isPartial: hour === null || parts.length < PARTS_OF_DAY.length || days.length < view.days,
    timeZone: own.date === local.date && own.hour === local.hour ? null : timeZone,
  };
}

/**
 * The chance of rain in the night after a day, where the day's alone would mislead: there
 * is none by day, or it is likely at night and more so than by day. Else one number does.
 */
function nightRain({ precipitation, night }: WeatherDay): number | null {
  const byDay = shownChance(precipitation);
  const atNight = shownChance(night);
  if (atNight === null) return null;
  return byDay === null || (isLikely(night) && atNight > byDay) ? night : null;
}

/** The coming hours, a part of the day at a time. */
function partsFrom(hours: readonly WeatherHour[], timeZone: string | null, now: number): PartView[] {
  const { partStarts, minPartHours } = getConfig().startPage.weather.view;
  const today = localTime(now, timeZone).date;
  const groups: (Moment & { key: string; hours: WeatherHour[] })[] = [];
  for (const h of hours) {
    if (h.at + HOUR_MS <= now) continue;
    const { date, hour } = localTime(h.at, timeZone);
    // Before the morning it is still last night, which began on the date before.
    const smallHours = hour < partStarts[0]!;
    const part = smallHours ? "night" : PARTS_OF_DAY[partStarts.filter((start) => hour >= start).length - 1]!;
    const key = `${part} ${smallHours ? localTime(h.at - 12 * HOUR_MS, timeZone).date : date}`;
    const last = groups[groups.length - 1];
    if (last?.key === key) last.hours.push(h);
    else if (groups.length <= PARTS_OF_DAY.length) groups.push({ key, part, tomorrow: date !== today && !smallHours, hours: [h] });
    else break;
  }
  // The last hour of a part is what "now" says already.
  if (groups.length > 1 && groups[0]!.hours.length < minPartHours) groups.shift();
  return groups.slice(0, PARTS_OF_DAY.length).map(({ part, tomorrow, hours: own }) => {
    const temperatures = own.map((h) => h.temperature);
    const average = Math.round(temperatures.reduce((a, b) => a + b, 0) / own.length) || 0; // never "-0"
    return {
      part,
      tomorrow,
      temperature: part === "afternoon" ? Math.max(...temperatures) : part === "night" ? Math.min(...temperatures) : average,
      ...summedUp(own)!,
      // A winter morning is half dark, and still nobody expects a moon there.
      isDay: part === "evening" ? own.filter((h) => h.isDay).length * 2 > own.length : part !== "night",
      gusts: highest(own.map((h) => h.gusts)),
    };
  });
}
