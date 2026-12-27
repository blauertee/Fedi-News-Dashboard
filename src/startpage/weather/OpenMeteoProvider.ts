import type { NetFacade } from "../../platform/net/NetFacade.js";
import type { NetRequest } from "../../platform/net/NetBackend.js";
import { AppError, HttpError } from "../../platform/net/NetErrors.js";
import { getConfig } from "../../config/Config.js";
import { tidyText } from "../text.js";
import { ownFirst } from "../ownFirst.js";
import type { WeatherProvider } from "./WeatherProvider.js";
import { isTimeZone, localTime } from "./localTime.js";
import {
  coarsePlace,
  dateOf,
  highest,
  summedUp,
  type WeatherCondition,
  type WeatherDay,
  type WeatherHour,
  type WeatherPlace,
  type WeatherReport,
} from "./weather.js";

/**
 * Open-Meteo (open-meteo.com): no key, no account, any origin (CORS `*`), one
 * ~6 KB answer with the hours and days the page shows, and a place search
 * from the same operator — so only one third party is ever involved, and it
 * covers Austria, Switzerland and everywhere else too. Free for
 * **non-commercial** use (under 10,000 calls a day; a request for at most ten
 * variables and two weeks counts as one), data under CC BY 4.0: the
 * attribution link must stand next to the weather. The runner-up, Bright Sky
 * (DWD data, any use), has no place search and no daily values and answers
 * with ten times the data. It has no official severe-weather warnings.
 */
export class OpenMeteoProvider implements WeatherProvider {
  constructor(private readonly net: NetFacade) {}

  get attributionUrl(): string {
    return getConfig().startPage.weather.attributionUrl;
  }

  async searchPlaces(query: string, language: string): Promise<WeatherPlace[]> {
    const { geocodingUrl, askPlaces } = getConfig().startPage.weather;
    const params = new URLSearchParams({ name: query, count: String(askPlaces), language, format: "json" });
    return parsePlaces(await this.getJson(`${geocodingUrl}?${params}`), { query, language });
  }

  async forecast(place: WeatherPlace): Promise<WeatherReport> {
    const { forecastUrl, forecastDays } = getConfig().startPage.weather;
    const { lat, lon } = coarsePlace(place);
    const params = new URLSearchParams({
      latitude: String(lat),
      longitude: String(lon),
      // With `daily` ten in all: one more, and the request counts as several.
      hourly: "temperature_2m,apparent_temperature,precipitation_probability,weather_code,wind_gusts_10m,is_day",
      daily: "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max",
      timezone: "auto", // days begin at the place's own midnight
      timeformat: "unixtime",
      forecast_days: String(forecastDays),
    });
    return parseForecast(await this.getJson(`${forecastUrl}?${params}`));
  }

  private async getJson(url: string): Promise<unknown> {
    const req: NetRequest = { url, responseType: "json", timeoutMs: getConfig().startPage.weather.timeoutMs };
    const res = await this.net.scrape(req);
    if (!res.ok) throw new HttpError(`open-meteo: HTTP ${res.status}`, res.status);
    try {
      return await res.json();
    } catch {
      throw malformed();
    }
  }
}

function malformed(): AppError {
  return new AppError("open-meteo answered with something unexpected", "server");
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** The place search's answer, the town in the user's own country first (`asked`); no match at all comes back without `results`. */
export function parsePlaces(body: unknown, asked?: { query: string; language: string }): WeatherPlace[] {
  if (!isObject(body)) throw malformed();
  const { maxNameChars, maxPlaces } = getConfig().startPage.weather;
  const found: { place: WeatherPlace; district: string; country: string }[] = [];
  for (const r of Array.isArray(body["results"]) ? body["results"] : []) {
    if (!isObject(r) || !isNumber(r["latitude"]) || !isNumber(r["longitude"])) continue;
    if (Math.abs(r["latitude"]) > 90 || Math.abs(r["longitude"]) > 180) continue;
    const text = (key: string): string => (typeof r[key] === "string" ? tidyText(r[key], maxNameChars) : "");
    const name = text("name");
    if (!name) continue;
    const region = joined([text("admin1"), text("country")], name);
    const place = coarsePlace({ name, region: tidyText(region, maxNameChars), lat: r["latitude"], lon: r["longitude"] });
    // On the coarse grid a town and its own district are one place.
    if (found.some((f) => f.place.name === name && f.place.lat === place.lat && f.place.lon === place.lon)) continue;
    found.push({ place, district: text("admin2"), country: text("country_code").toUpperCase() });
  }
  // Two towns of one name in one region ("Munster, Grand Est"): their districts tell them apart.
  const alike = (a: WeatherPlace, b: WeatherPlace): boolean => a.name === b.name && a.region === b.region;
  const ordered = asked ? ownFirst(found, asked, (f) => ({ name: f.place.name, country: f.country })) : found;
  return ordered.slice(0, maxPlaces).map(({ place, district }) => {
    if (found.filter((f) => alike(f.place, place)).length < 2) return place;
    return { ...place, region: tidyText(joined([district, place.region], place.name), maxNameChars) };
  });
}

/** The parts that say something, without repeats or the town's own name. */
function joined(parts: string[], name: string): string {
  return [...new Set(parts)].filter((p) => p && p !== name).join(", ");
}

/**
 * The forecast's parallel arrays as hours and days; entries with gaps are left
 * out. Rain, its chance and gusts are given for the hour *before* a time, so an
 * hour's own stand in the next entry; the temperature is that of the moment.
 */
export function parseForecast(body: unknown): WeatherReport {
  if (!isObject(body)) throw malformed();
  const { hourlyDays, view } = getConfig().startPage.weather;
  const column = (group: string, name: string): unknown[] => {
    const g = body[group];
    const v = isObject(g) ? g[name] : undefined;
    return Array.isArray(v) ? v : [];
  };
  const timeZone = isTimeZone(body["timezone"]) ? body["timezone"] : null;
  const hours: WeatherHour[] = [];
  const [times, temps, codes] = [column("hourly", "time"), column("hourly", "temperature_2m"), column("hourly", "weather_code")];
  const [day, feels] = [column("hourly", "is_day"), column("hourly", "apparent_temperature")];
  const [rain, gusts] = [column("hourly", "precipitation_probability"), column("hourly", "wind_gusts_10m")];
  times.forEach((t, i) => {
    const [temp, code, felt] = [temps[i], codes[i], feels[i]];
    if (!isNumber(t) || !isNumber(temp) || !isNumber(code)) return;
    const next = times[i + 1] === t + HOUR_S ? i + 1 : -1;
    const [ownCode, p, gust] = [codes[next], rain[next], gusts[next]];
    hours.push({
      at: t * 1000,
      temperature: degrees(temp),
      condition: conditionOf(isNumber(ownCode) ? ownCode : code),
      isDay: day[i] !== 0,
      feelsLike: isNumber(felt) ? degrees(felt) : null,
      precipitation: isNumber(p) ? share(p) : null,
      gusts: isNumber(gust) ? Math.round(gust) : null,
    });
  });
  // The provider's own words for a day are the worst of its 24 hours: one shower at night, and the week looks like
  // rain. They are only for a day whose hours are missing or don't say how likely rain is. Else day and night are
  // summed up apart; the night belongs to the day before it, as everywhere in the view.
  const [morning, night] = [view.partStarts[0]!, view.partStarts[view.partStarts.length - 1]!];
  const byDay = new Map<string, WeatherHour[]>();
  const byNight = new Map<string, WeatherHour[]>();
  for (const h of hours) {
    const { date, hour } = localTime(h.at, timeZone);
    const isNight = hour < morning || hour >= night;
    const day = hour < morning ? localTime(h.at - 12 * HOUR_S * 1000, timeZone).date : date;
    const [groups, own] = isNight ? [byNight, byNight.get(day)] : [byDay, byDay.get(day)];
    if (own) own.push(h);
    else groups.set(day, [h]);
  }
  const days: WeatherDay[] = [];
  const [max, min] = [column("daily", "temperature_2m_max"), column("daily", "temperature_2m_min")];
  const [dayCodes, dayRain] = [column("daily", "weather_code"), column("daily", "precipitation_probability_max")];
  column("daily", "time").forEach((t, i) => {
    const [hi, lo, code, p] = [max[i], min[i], dayCodes[i], dayRain[i]];
    if (!isNumber(t) || !isNumber(hi) || !isNumber(lo) || !isNumber(code)) return;
    const d: WeatherDay = { start: t * 1000, min: degrees(lo), max: degrees(hi), condition: conditionOf(code), precipitation: isNumber(p) ? share(p) : null, night: null };
    const date = dateOf(d, timeZone);
    const byHours = summedUp(byDay.get(date) ?? []);
    // One or the other: mixed, sun could stand beside "100 %".
    if (byHours === null || byHours.precipitation === null) days.push(d);
    else days.push({ ...d, ...byHours, night: highest((byNight.get(date) ?? []).map((h) => h.precipitation)) });
  });
  if (days.length === 0) throw malformed();
  return { timeZone, hours: hours.slice(0, hourlyDays * 24), days };
}

const HOUR_S = 60 * 60;

/** Per cent as 0..1. */
function share(percent: number): number {
  return Math.min(1, Math.max(0, percent / 100));
}

/** Whole degrees, never "-0". */
function degrees(v: number): number {
  return Math.round(v) || 0;
}

/** WMO weather interpretation codes, as Open-Meteo documents them. */
export function conditionOf(code: number): WeatherCondition {
  if (code <= 1) return "clear"; // clear, mainly clear
  if (code === 2) return "partlyCloudy";
  if (code === 45 || code === 48) return "fog";
  if (code === 51 || code === 53 || code === 55) return "drizzle";
  if (code === 56 || code === 57 || code === 66 || code === 67) return "freezingRain"; // or drizzle
  if (code === 61 || code === 63 || code === 65) return "rain";
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return "snow";
  if (code >= 80 && code <= 82) return "showers";
  if (code >= 95 && code <= 99) return "thunderstorm";
  return "cloudy"; // 3 = overcast, and anything new
}
