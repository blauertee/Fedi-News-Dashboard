import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import type { NewsItem } from "../domain/models.js";
import { regionalOutlets } from "./OutletListStore.js";
import { StartPagePrefs } from "../startpage/StartPagePrefs.js";
import { attempt } from "../util/attempt.js";
import { isStampOf, loadRegion, markStories } from "../region/RegionService.js";
import { regionalStories } from "../region/regionMatcher.js";
import { countryOfOutlet, placedSection } from "../pipeline/stages/SectionClassifier.js";
import { matchesOutlet, outletIdentity } from "../pipeline/outletIdentity.js";
import { countryByName, countryOfLocale } from "../lang/countries.js";
import { browserLanguages } from "../lang/locale.js";
import { getConfig } from "../config/Config.js";

/** Where the user is at home, as far as anybody knows. */
export interface Home {
  /** ISO 3166-1 code; null: no telling. */
  country: string | null;
  /** The number of the region set, or null. */
  region: number | null;
}

/**
 * Settles where a story stands for *this* user. What a story says of itself (`NewsItem.filed`,
 * `near`) holds for everybody; which country's affairs are "national" and which stories are from
 * "the region" depends on where the user is at home. So `section` is worked out anew for every
 * edition, and moving house needs no story to be read again.
 */
export async function settleSections(storage: StorageFacade, items: readonly NewsItem[]): Promise<Home> {
  const [region, marked] = await Promise.all([loadRegion(storage), regionalOutlets(storage).list()]);
  if (region) await attempt("look for the region's stories", markStories(storage, items));
  const country = region?.country ?? (await homeCountry(storage, items));
  const here = new Set(marked);
  const regional = region
    ? regionalStories(items.filter((i) => i.viaTag === undefined), (stamp) => isStampOf(stamp, region), (i) => here.size > 0 && matchesOutlet(outletIdentity(i), here))
    : null;
  for (const item of items) {
    const why = regional?.get(item.canonicalUrl);
    const section = why ? "region" : placedSection(item.filed ?? {}, country);
    if (section) item.section = section;
    else delete item.section;
    if (why) item.regional = why;
    else delete item.regional;
  }
  return { country, region: region?.id ?? null };
}

/**
 * The user's country without a region: the one their weather is for; else the one most of their
 * outlets are from, by their addresses; else the one their browser's language names, or is mostly
 * spoken in.
 */
async function homeCountry(storage: StorageFacade, items: readonly NewsItem[]): Promise<string | null> {
  const place = await new StartPagePrefs(storage).weatherPlace();
  const weather = place && countryByName(place.region.split(", ").at(-1) ?? "");
  return weather ?? countryOfOutlets(items) ?? countryOfLocale(browserLanguages());
}

/** The country at least `home.minShare` of the outlets with a country's address are from, or null. */
export function countryOfOutlets(items: readonly Pick<NewsItem, "outletDomain">[]): string | null {
  const { minOutlets, minShare } = getConfig().home;
  const counts = new Map<string, number>();
  const outlets = new Set(items.map((i) => i.outletDomain));
  for (const domain of outlets) {
    const country = countryOfOutlet(`https://${domain}/`);
    if (country) counts.set(country, (counts.get(country) ?? 0) + 1);
  }
  const total = [...counts.values()].reduce((sum, n) => sum + n, 0);
  const [top] = [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  return top && total >= minOutlets && top[1] / total >= minShare ? top[0] : null;
}
