import { getConfig } from "../../config/Config.js";
import { isTidyText } from "../text.js";

/**
 * The weather glance's own small model — what a provider has to deliver and
 * what a view shows — independent of any provider. Pure.
 */

/** The town the weather is for. Coordinates are only ever the rounded ones. */
export interface WeatherPlace {
  name: string;
  /** Region and country, to tell two towns of one name apart ("Bayern, Deutschland"); may be empty. */
  region: string;
  lat: number;
  lon: number;
}

/** Everything the glance can depict; each has a symbol (`ui/weatherSymbols.ts`) and a word (`startPage.weather.condition`). */
export const WEATHER_CONDITIONS = [
  "clear",
  "partlyCloudy",
  "cloudy",
  "fog",
  "drizzle",
  "rain",
  "sleet",
  "snow",
  "showers",
  "thunderstorm",
] as const;
export type WeatherCondition = (typeof WEATHER_CONDITIONS)[number];

export interface WeatherHour {
  /** Start of the hour, epoch ms. */
  at: number;
  /** °C, whole degrees. */
  temperature: number;
  condition: WeatherCondition;
  isDay: boolean;
}

export interface WeatherDay {
  /** Local midnight at the place, epoch ms. */
  start: number;
  min: number;
  max: number;
  condition: WeatherCondition;
  /** Chance of rain or snow, 0..1; null when the provider doesn't say. */
  precipitation: number | null;
}

/** One provider answer: enough hours and days ahead to stay useful while cached. */
export interface WeatherReport {
  hours: WeatherHour[];
  days: WeatherDay[];
}

/** What the page shows: the hour and the days that are current *now*, from a cached report. */
export interface WeatherGlance {
  placeName: string;
  now: Omit<WeatherHour, "at"> | null;
  today: WeatherDay;
  tomorrow: WeatherDay | null;
  /** When the report was fetched, epoch ms. */
  fetchedAt: number;
}

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/**
 * The glance at `now` from a report fetched at `fetchedAt`. The report holds
 * the coming hours, so a page opened later still shows its own hour's forecast
 * without a request — and yesterday's "tomorrow" is today. Null once the
 * report no longer covers today.
 */
export function glanceOf(place: WeatherPlace, report: WeatherReport, fetchedAt: number, now: number): WeatherGlance | null {
  const i = report.days.findIndex((d, n) => d.start <= now && now < (report.days[n + 1]?.start ?? d.start + DAY_MS));
  const today = report.days[i];
  if (!today) return null;
  const hour = report.hours.find((h) => h.at <= now && now < h.at + HOUR_MS);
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
