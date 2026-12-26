import { getConfig } from "../config/Config.js";
import { isTidyText } from "../startpage/text.js";

/**
 * Where the user is at home: the first-level unit below the country — a Land, a canton, a
 * région — that a town or village belongs to. The person who sets the page up types the place; the
 * place search answers which unit that is (docs/ARCHITECTURE.md, "The user's region").
 */
export interface HomeRegion {
  /** The town or village, as the search calls it. */
  place: string;
  /** The unit it is in ("Niedersachsen"). */
  name: string;
  /** ISO 3166-1 code of the country. */
  country: string;
  /** The unit's number at GeoNames, which Wikidata knows too: no name is ever compared to find it. */
  id: number;
}

/** What a search found: a place, and what tells it from others of its name. */
export interface RegionMatch extends HomeRegion {
  /** District and country, for the choice between two places of one name. */
  detail: string;
}

/**
 * The places of a region, from Wikidata: each name with its item's number, and whether it is
 * doubtful — a surname, or the name of several things.
 */
export interface Gazetteer {
  /** Number of the region's own item. */
  region: number;
  names: [name: string, item: number, doubtful: 0 | 1][];
}

/** Strict check of a stored or imported region. */
export function isHomeRegion(v: unknown): v is HomeRegion {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  const { place, name, country, id, ...rest } = v as Record<string, unknown>;
  const { maxNameChars } = getConfig().region;
  return (
    Object.keys(rest).length === 0 &&
    isTidyText(place, maxNameChars) &&
    isTidyText(name, maxNameChars) &&
    typeof country === "string" &&
    /^[A-Z]{2}$/.test(country) &&
    typeof id === "number" &&
    Number.isSafeInteger(id) &&
    id > 0
  );
}
