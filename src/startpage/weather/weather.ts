import { getConfig } from "../../config/Config.js";
import { isTidyText } from "../text.js";
import { localTime } from "./localTime.js";

/**
 * The weather's own small model — what a provider has to deliver, and the glance
 * in the top line — independent of any provider. Pure. The view behind the
 * glance: `forecastView.ts`.
 */

/** The town the weather is for. Coordinates are only ever the rounded ones. */
export interface WeatherPlace {
  name: string;
  /** Region and country, to tell two towns of one name apart ("Bayern, Deutschland"); may be empty. */
  region: string;
  lat: number;
  lon: number;
}

/** Everything the weather can be; each has a symbol (`ui/weatherSymbols.ts`) and a word (`weather.condition`). */
export const WEATHER_CONDITIONS = [
  "clear",
  "partlyCloudy",
  "cloudy",
  "fog",
  "drizzle",
  "rain",
  "showers",
  "snow",
  /** Rain or drizzle that freezes on the ground. */
  "freezingRain",
  "thunderstorm",
] as const;
export type WeatherCondition = (typeof WEATHER_CONDITIONS)[number];

/** One hour at the place. What the provider doesn't say is null. */
export interface WeatherHour {
  /** Start of the hour, epoch ms. */
  at: number;
  /** °C, whole degrees. */
  temperature: number;
  condition: WeatherCondition;
  isDay: boolean;
  /** What it feels like with wind and damp, °C, whole degrees. */
  feelsLike: number | null;
  /** Chance of rain or snow in this hour, 0..1. */
  precipitation: number | null;
  /** The strongest gusts, km/h. */
  gusts: number | null;
}

export interface WeatherDay {
  /** Where the provider lets the day begin, epoch ms: midnight at the place, give or take a clock change. */
  start: number;
  min: number;
  max: number;
  /** What it is like from morning to evening, not the worst of its 24 hours. */
  condition: WeatherCondition;
  /** Chance of rain or snow in that time, 0..1; null when the provider doesn't say. */
  precipitation: number | null;
  /** …and in the night that follows; null when its hours are missing, or the chance is the whole day's already. */
  night: number | null;
}

/** One provider answer: enough hours and days ahead to stay useful while cached. */
export interface WeatherReport {
  /** The place's (IANA); null: unknown, then this device's is taken. */
  timeZone: string | null;
  hours: WeatherHour[];
  days: WeatherDay[];
}

const HEAVINESS = new Map(WEATHER_CONDITIONS.map((c, i) => [c, i]));
const DRY: readonly WeatherCondition[] = ["clear", "partlyCloudy", "cloudy"];

/** Something is falling. */
export function isWet(c: WeatherCondition): boolean {
  return c !== "fog" && !DRY.includes(c);
}

/**
 * Several hours summed up as someone would: one condition, and the highest chance of
 * rain. The two agree: where rain is likely, the condition shows it — the provider's
 * chance comes from many model runs, its condition from a single one. Otherwise rain
 * and snow count from `wetShare` of the hours on, a thunderstorm or freezing rain
 * however short it is; and it is as cloudy as it is on average. Null without hours.
 */
export function summedUp(hours: readonly WeatherHour[]): Pick<WeatherDay, "condition" | "precipitation"> | null {
  if (hours.length === 0) return null;
  const { wetShare } = getConfig().startPage.weather;
  const precipitation = highest(hours.map((h) => h.precipitation));
  const all = hours.map((h) => h.condition);
  const as = (condition: WeatherCondition): Pick<WeatherDay, "condition" | "precipitation"> => ({ condition, precipitation });

  for (const c of ["thunderstorm", "freezingRain"] as const) if (all.includes(c)) return as(c);
  const likely = isLikely(precipitation);
  const wet = all.filter(isWet);
  if (wet.length > 0 && (likely || wet.length >= wetShare * all.length)) return as(mostFrequent(wet));
  const sky = all.map((c) => DRY.indexOf(c)).filter((i) => i >= 0);
  const cover = sky.length > 0 ? DRY[Math.round(sky.reduce((a, b) => a + b, 0) / sky.length)]! : "cloudy";
  if (likely) return as(hours.every((h) => h.temperature <= 0) ? "snow" : cover === "cloudy" ? "rain" : "showers");
  return as(all.filter((c) => c === "fog").length * 2 > all.length ? "fog" : cover);
}

/** The highest of those that are known. */
export function highest(values: readonly (number | null)[]): number | null {
  const known = values.filter((v) => v !== null);
  return known.length > 0 ? Math.max(...known) : null;
}

/** …and of two equally frequent ones the heavier. */
function mostFrequent(conditions: readonly WeatherCondition[]): WeatherCondition {
  const count = (c: WeatherCondition): number => conditions.filter((x) => x === c).length;
  return conditions.reduce((best, c) => (count(c) - count(best) || HEAVINESS.get(c)! - HEAVINESS.get(best)!) > 0 ? c : best);
}

/** A chance of rain as it is shown: in steps, as nothing finer is known; null when it isn't worth mentioning. */
export function shownChance(precipitation: number | null): number | null {
  if (precipitation === null) return null;
  const { chanceStep, chanceFrom } = getConfig().startPage.weather.view;
  const perWhole = Math.round(1 / chanceStep);
  const chance = Math.round(precipitation * perWhole) / perWhole;
  return chance >= chanceFrom ? chance : null;
}

/** Rain or snow is likely — going by the chance as it is shown, so that no two "60 %" differ. */
export function isLikely(precipitation: number | null): boolean {
  return (shownChance(precipitation) ?? 0) >= getConfig().startPage.weather.likelyFrom;
}

/** What the page shows: the hour and the days that are current *now*, from a cached report. */
export interface WeatherGlance {
  placeName: string;
  now: Pick<WeatherHour, "temperature" | "condition" | "isDay"> | null;
  today: WeatherDay;
  tomorrow: WeatherDay | null;
  /** When the report was fetched, epoch ms. */
  fetchedAt: number;
}

const HOUR_MS = 60 * 60 * 1000;

/** The calendar date a day of the report stands for: the one at its noon, whatever the clocks did in the night. */
export function dateOf(day: WeatherDay, timeZone: string | null): string {
  return localTime(day.start + 12 * HOUR_MS, timeZone).date;
}

/** The hour `now` lies in. */
export function hourAt(report: WeatherReport, now: number): WeatherHour | null {
  return report.hours.find((h) => h.at <= now && now < h.at + HOUR_MS) ?? null;
}

/**
 * The glance at `now` from a report fetched at `fetchedAt`. The report holds
 * the coming hours, so a page opened later still shows its own hour's forecast
 * without a request — and yesterday's "tomorrow" is today. Null once the
 * report no longer covers today.
 */
export function glanceOf(place: WeatherPlace, report: WeatherReport, fetchedAt: number, now: number): WeatherGlance | null {
  const { date } = localTime(now, report.timeZone);
  const i = report.days.findIndex((d) => dateOf(d, report.timeZone) === date);
  const today = report.days[i];
  if (!today) return null;
  const hour = hourAt(report, now);
  return {
    placeName: place.name,
    now: hour ? { temperature: hour.temperature, condition: hour.condition, isDay: hour.isDay } : null,
    today,
    tomorrow: report.days[i + 1] ?? null,
    fetchedAt,
  };
}

/** A coordinate on the coarse grid (`gridDegrees`), so the exact one is neither stored nor sent. */
export function roundToGrid(value: number, grid = getConfig().startPage.weather.gridDegrees): number {
  // Dividing by the inverse avoids 51.900000000000006.
  const perDegree = Math.round(1 / grid);
  return Math.round(value * perDegree) / perDegree;
}

/** The place with coordinates on the grid. */
export function coarsePlace(place: WeatherPlace): WeatherPlace {
  return { ...place, lat: roundToGrid(place.lat), lon: roundToGrid(place.lon) };
}

/** Strict check of a stored or imported place; exact coordinates are refused too. */
export function isWeatherPlace(v: unknown): v is WeatherPlace {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  const { name, region, lat, lon, ...rest } = v as Record<string, unknown>;
  const { maxNameChars } = getConfig().startPage.weather;
  return (
    Object.keys(rest).length === 0 &&
    isTidyText(name, maxNameChars) &&
    (region === "" || isTidyText(region, maxNameChars)) &&
    isCoordinate(lat, 90) &&
    isCoordinate(lon, 180)
  );
}

function isCoordinate(v: unknown, limit: number): v is number {
  return typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= limit && roundToGrid(v) === v;
}
