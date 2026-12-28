import type { TopSite, TopSiteLists } from "../platform/ext/TopSites.js";
import { httpUrl } from "../util/url.js";

/** A tile. */
export interface FrequentSite {
  url: string;
  name: string;
  /** A picture as data, never an address to load one from. */
  icon: string | null;
}

/**
 * The tiles of the new tab: those of the browser's own, in its order, without the paid ones.
 * (Pure.)
 *
 * The browser doesn't say which ones are paid. But it also has the list of what the user visits
 * or has pinned, and nothing paid is in that: so a tile is shown if it is in there, too. That
 * leaves out what Firefox suggests to somebody who has visited nothing yet, as those can't be told
 * from the paid ones either. A paid tile takes the place of a site of the same name that the
 * user does visit; there the user's own comes back, with its own address.
 */
export function frequentSites({ shown, own }: TopSiteLists, max: number): FrequentSite[] {
  const byUrl = new Map(own.map((s) => [s.url, s]));
  const byHost = new Map<string, TopSite>();
  for (const s of own) if (!byHost.has(hostOf(s.url))) byHost.set(hostOf(s.url), s);
  const tiles = new Map<string, FrequentSite>();
  for (const tile of shown) {
    const same = byUrl.get(tile.url);
    const site = same ?? byHost.get(hostOf(tile.url));
    const url = site && httpUrl(site.url);
    if (!url || tiles.has(url)) continue;
    // The name under the browser's own tile: what the user has called it, else the page's title.
    const name = (same && !tile.isSearch ? tile.title : site.title).trim() || hostOf(url);
    tiles.set(url, { url, name, icon: same && tile.icon?.startsWith("data:image/") ? tile.icon : null });
    if (tiles.size === max) break;
  }
  return [...tiles.values()];
}

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

/** What stands on a tile without a picture. */
export function initialOf(name: string): string {
  return (/[\p{L}\p{N}]/u.exec(name)?.[0] ?? "").toLocaleUpperCase();
}
