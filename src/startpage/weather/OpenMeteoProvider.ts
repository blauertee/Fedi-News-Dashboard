import type { NetFacade } from "../../platform/net/NetFacade.js";
import type { NetRequest } from "../../platform/net/NetBackend.js";
import { AppError, HttpError } from "../../platform/net/NetErrors.js";
import { getConfig } from "../../config/Config.js";
import { tidyText } from "../text.js";
import type { WeatherProvider } from "./WeatherProvider.js";
import {
  coarsePlace,
  type WeatherCondition,
  type WeatherDay,
  type WeatherHour,
  type WeatherPlace,
  type WeatherReport,
} from "./weather.js";

/**
 * Open-Meteo (open-meteo.com): no key, no account, any origin (CORS `*`), one
 * ~2 KB answer with the hours and days the glance needs, and a place search
 * from the same operator — so only one third party is ever involved, and it
 * covers Austria, Switzerland and everywhere else too. Free for
 * **non-commercial** use (under 10,000 calls a day), data under CC BY 4.0: the
 * attribution link must stand next to the weather. The runner-up, Bright Sky
 * (DWD data, any use), has no place search and no daily values and answers
 * with ten times the data.
 */
export class OpenMeteoProvider implements WeatherProvider {
  constructor(private readonly net: NetFacade) {}

  get attributionUrl(): string {
    return getConfig().startPage.weather.attributionUrl;
  }

  async searchPlaces(query: string, language: string): Promise<WeatherPlace[]> {
    const { geocodingUrl, maxPlaces } = getConfig().startPage.weather;
    const params = new URLSearchParams({ name: query, count: String(maxPlaces), language, format: "json" });
    return parsePlaces(await this.getJson(`${geocodingUrl}?${params}`));
  }

  async forecast(place: WeatherPlace): Promise<WeatherReport> {
    const { forecastUrl, forecastDays } = getConfig().startPage.weather;
    const { lat, lon } = coarsePlace(place);
    const params = new URLSearchParams({
      latitude: String(lat),
      longitude: String(lon),
      hourly: "temperature_2m,weather_code,is_day",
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

/** The place search's answer; no match at all comes back without `results`. */
export function parsePlaces(body: unknown): WeatherPlace[] {
  if (!isObject(body)) throw malformed();
  const { maxNameChars, maxPlaces } = getConfig().startPage.weather;
  const found: { place: WeatherPlace; district: string }[] = [];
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
    found.push({ place, district: text("admin2") });
  }
  // Two towns of one name in one region ("Munster, Grand Est"): their districts tell them apart.
  const alike = (a: WeatherPlace, b: WeatherPlace): boolean => a.name === b.name && a.region === b.region;
  return found.slice(0, maxPlaces).map(({ place, district }) => {
    if (found.filter((f) => alike(f.place, place)).length < 2) return place;
    return { ...place, region: tidyText(joined([district, place.region], place.name), maxNameChars) };
  });
}

/** The parts that say something, without repeats or the town's own name. */
function joined(parts: string[], name: string): string {
  return [...new Set(parts)].filter((p) => p && p !== name).join(", ");
}

/** The forecast's parallel arrays as hours and days; entries with gaps are left out. */
export function parseForecast(body: unknown): WeatherReport {
  if (!isObject(body)) throw malformed();
  const column = (group: string, name: string): unknown[] => {
    const g = body[group];
    const v = isObject(g) ? g[name] : undefined;
    return Array.isArray(v) ? v : [];
  };
  const hours: WeatherHour[] = [];
  const [temps, codes, day] = [column("hourly", "temperature_2m"), column("hourly", "weather_code"), column("hourly", "is_day")];
  column("hourly", "time").forEach((t, i) => {
    const [temp, code] = [temps[i], codes[i]];
    if (!isNumber(t) || !isNumber(temp) || !isNumber(code)) return;
    hours.push({ at: t * 1000, temperature: degrees(temp), condition: conditionOf(code), isDay: day[i] !== 0 });
  });
  const days: WeatherDay[] = [];
  const [max, min] = [column("daily", "temperature_2m_max"), column("daily", "temperature_2m_min")];
  const [dayCodes, rain] = [column("daily", "weather_code"), column("daily", "precipitation_probability_max")];
  column("daily", "time").forEach((t, i) => {
    const [hi, lo, code, p] = [max[i], min[i], dayCodes[i], rain[i]];
    if (!isNumber(t) || !isNumber(hi) || !isNumber(lo) || !isNumber(code)) return;
    const precipitation = isNumber(p) ? Math.min(1, Math.max(0, p / 100)) : null;
    days.push({ start: t * 1000, min: degrees(lo), max: degrees(hi), condition: conditionOf(code), precipitation });
  });
  if (days.length === 0) throw malformed();
  return { hours, days };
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
  if (code === 56 || code === 57 || code === 66 || code === 67) return "sleet"; // freezing drizzle / rain
  if (code === 61 || code === 63 || code === 65) return "rain";
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return "snow";
  if (code >= 80 && code <= 82) return "showers";
  if (code >= 95 && code <= 99) return "thunderstorm";
  return "cloudy"; // 3 = overcast, and anything new
}
