import { webext } from "./webext.js";
import { getConfig } from "../../config/Config.js";

/** A site as the browser lists it. */
export interface TopSite {
  url: string;
  title: string;
  /** Its icon as data; null where the browser has none. */
  icon: string | null;
  /** A shortcut to a search, not a site to go to. */
  isSearch: boolean;
}

export interface TopSiteLists {
  /** What the browser's own new tab shows, in its order. Paid tiles are among them, and nothing marks them. */
  shown: TopSite[];
  /** What the user visits most or has pinned there. Nothing paid is ever in here. With icons only where one of these may be needed in the place of a paid tile. */
  own: TopSite[];
}

/**
 * The sites the user visits most, as the browser itself lists them in its new tab. Reading them
 * takes a permission ("Access browsing history") that is optional: asked for by a click, and
 * given back when the user no longer wants them. The lists are read when they are needed and
 * kept nowhere. A capability like `HostAccess`, chosen in `Bootstrap`.
 */
export interface TopSites {
  granted(): Promise<boolean>;
  /** Ask for the permission. Straight from a click handler, before anything is awaited. */
  request(): Promise<boolean>;
  giveBack(): Promise<void>;
  lists(): Promise<TopSiteLists>;
  /** `cb` runs whenever `granted()` may have changed. */
  onChange(cb: () => void): void;
}

const PERMISSION = { permissions: ["topSites"] };

export class FirefoxTopSites implements TopSites {
  async granted(): Promise<boolean> {
    return (await webext().permissions?.contains(PERMISSION)) ?? false;
  }

  request(): Promise<boolean> {
    // No `await` before this call: it must stay inside the click's user gesture.
    return webext().permissions?.request(PERMISSION) ?? Promise.resolve(false);
  }

  async giveBack(): Promise<void> {
    await webext().permissions?.remove?.(PERMISSION);
  }

  async lists(): Promise<TopSiteLists> {
    const { topSites } = webext();
    if (!topSites) return { shown: [], own: [] };
    const limit = getConfig().startPage.newTab.askSites;
    const [listed, own] = await Promise.all([
      topSites.get({ newtab: true, includeFavicon: true, limit }),
      // Without icons: asked for them, too, Firefox fails as soon as there is a gap between two pinned sites (seen in 162).
      topSites.get({ includePinned: true, limit }),
    ]);
    // Null where Firefox leaves a place free: before a site pinned further back than there are others.
    const shown = listed.filter((s) => s !== null && s !== undefined);
    const urls = new Set(own.map((s) => s.url));
    const visited = shown.every((s) => urls.has(s.url)) ? [] : await topSites.get({ includeFavicon: true, limit });
    const icons = new Map(visited.map((s) => [s.url, s.favicon]));
    const site = ({ type, url, title, favicon }: (typeof own)[number]): TopSite => ({ url, title: title ?? "", icon: favicon ?? null, isSearch: type === "search" });
    return { shown: shown.map(site), own: own.map((s) => site({ ...s, favicon: icons.get(s.url) ?? null })) };
  }

  onChange(cb: () => void): void {
    const { permissions } = webext();
    permissions?.onAdded?.addListener(() => cb());
    permissions?.onRemoved?.addListener(() => cb());
  }
}

/** Where the manifest offers it: Firefox on a computer, whose new tab has room for them. Not in a private window: Firefox's own shows none there either. */
export function selectTopSites(isDesktopFirefox: boolean): TopSites | null {
  if (!isDesktopFirefox) return null;
  const ext = webext();
  return ext.runtime.getManifest?.().optional_permissions?.includes("topSites") && !ext.extension?.inIncognitoContext ? new FirefoxTopSites() : null;
}
