import type { RubricId } from "../domain/models.js";

/**
 * The `region` slice of the config: the user's own region (src/region/*). `Config.ts` puts it in its
 * place; `public/config.json` carries the values in force.
 */
export interface RegionConfig {
  /** region/RegionFinder.ts: Open-Meteo's place search (GeoNames data, CC BY 4.0). */
  geocodingUrl: string;
  /** Matches asked for (100 at most), and offered, the town in the user's country first. */
  askMatches: number;
  maxMatches: number;
  searchTimeoutMs: number;
  maxNameChars: number;
  /** region/GazetteerClient.ts: the region's places, from Wikidata. */
  gazetteer: {
    endpoint: string;
    /** The service itself gives up after a minute. */
    timeoutMs: number;
    /** For all questions about a region together; must stay well under `refresh.scheduler.taskTimeoutMs`. */
    maxRunMs: number;
    /** A longer answer is cut, and then counts as none. */
    maxBytes: number;
    /** Tries per query while the service is busy, and the pause between them (ms). */
    attempts: number;
    retryAfterMs: number;
    /** Names in these languages ("mul": Wikidata's own for all). */
    languages: string[];
    /** Only places with an article in at least this many Wikipedias … */
    minSitelinks: number;
    /** … and of these the best known. */
    maxPlaces: number;
    namesPerRequest: number;
    /** Classes of items that make a name doubtful: disambiguation page, family name. */
    doubtfulClasses: string[];
    /** The names are fetched anew after this time (ms), or this long after an attempt that failed. */
    ttlMs: number;
    negativeTtlMs: number;
  };
  /** region/regionMatcher.ts: when a story is from there. */
  matching: {
    /** Shorter names are no evidence. */
    minKeyChars: number;
    /** An outlet is from the region if this many of its local stories name a well-known place there … */
    homeMinStories: number;
    /** … or all together this many different places, one that shares its name with nothing else counting `uniquePlaceWeight` times … */
    homeMinPlaces: number;
    uniquePlaceWeight: number;
    /** … if that is at least this share of them … */
    homeMinShare: number;
    /** … and this many times as many as have an address that names a place outside. */
    homeOverOthers: number;
    /** Rubrics whose stories stay where they are although they are from the region. */
    ownSections: RubricId[];
  };
}

export const DEFAULT_REGION: RegionConfig = {
  geocodingUrl: "https://geocoding-api.open-meteo.com/v1/search",
  askMatches: 50,
  maxMatches: 8,
  searchTimeoutMs: 15_000,
  maxNameChars: 80,
  gazetteer: {
    endpoint: "https://query.wikidata.org/sparql",
    timeoutMs: 65_000,
    maxRunMs: 150_000,
    maxBytes: 4_000_000,
    attempts: 2,
    retryAfterMs: 5_000,
    languages: ["de", "en", "mul"],
    minSitelinks: 3,
    maxPlaces: 3_500,
    namesPerRequest: 1_500,
    doubtfulClasses: ["Q4167410", "Q101352"],
    ttlMs: 180 * 24 * 60 * 60 * 1000,
    negativeTtlMs: 60 * 60 * 1000,
  },
  matching: { minKeyChars: 3, homeMinStories: 3, homeMinPlaces: 8, uniquePlaceWeight: 3, homeMinShare: 0.1, homeOverOthers: 3, ownSections: ["sport"] },
};
