import type { NetFacade } from "../platform/net/NetFacade.js";
import { AppError, HttpError } from "../platform/net/NetErrors.js";
import { getConfig } from "../config/Config.js";
import { tidyText } from "../startpage/text.js";
import { ownFirst } from "../startpage/ownFirst.js";
import { isHomeRegion, type RegionMatch } from "./region.js";

/**
 * Finds the region a town or village is in: Open-Meteo's place search, the same the weather
 * uses, over the data of GeoNames. It knows villages down to a few dozen people, answers with the
 * first-level unit *and its number*, and in the language asked for. One request per search.
 */
export class RegionFinder {
  constructor(private readonly net: NetFacade) {}

  async search(query: string, language: string): Promise<RegionMatch[]> {
    const { geocodingUrl, askMatches, maxMatches, searchTimeoutMs } = getConfig().region;
    const params = new URLSearchParams({ name: query, count: String(askMatches), language, format: "json" });
    const res = await this.net.scrape({ url: `${geocodingUrl}?${params}`, responseType: "json", timeoutMs: searchTimeoutMs });
    if (!res.ok) throw new HttpError(`place search: HTTP ${res.status}`, res.status);
    return ownFirst(parseRegions(await res.json().catch(() => null)), { query, language }, (m) => ({ name: m.place, country: m.country })).slice(0, maxMatches);
  }
}

/** The answer; without a match it has no `results`. Mountains and airports are left out, and what lies in no known unit. */
export function parseRegions(body: unknown): RegionMatch[] {
  if (typeof body !== "object" || body === null) throw new AppError("the place search answered with something unexpected", "server");
  const { maxNameChars } = getConfig().region;
  const results = (body as { results?: unknown }).results;
  const found: RegionMatch[] = [];
  for (const r of Array.isArray(results) ? (results as Record<string, unknown>[]) : []) {
    if (typeof r !== "object" || r === null) continue;
    // Feature classes of GeoNames: P… is a populated place.
    if (typeof r["feature_code"] === "string" && !r["feature_code"].startsWith("PPL")) continue;
    const text = (key: string): string => (typeof r[key] === "string" ? tidyText(r[key], maxNameChars) : "");
    const region = { place: text("name"), name: text("admin1"), country: text("country_code").toUpperCase(), id: r["admin1_id"] };
    if (!isHomeRegion(region)) continue;
    const detail = [...new Set([text("admin3") || text("admin2"), text("country")])].filter((t) => t && t !== region.name && t !== region.place).join(", ");
    if (!found.some((f) => f.place === region.place && f.id === region.id && f.detail === detail)) found.push({ ...region, detail });
  }
  return found;
}
