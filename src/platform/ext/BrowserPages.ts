import { webext } from "./webext.js";
import { getConfig } from "../../config/Config.js";

/** Which of the browser's own pages are this extension's page right now. */
export interface PagesNow {
  newTabs: boolean;
  /** The home page, which is also what new windows and a start of the browser show. */
  home: boolean;
}

/**
 * The browser's own settings for new tabs and the home page, as far as they are about
 * this extension's page. Only the manifest can enter it there (`chrome_url_overrides`,
 * `chrome_settings_overrides`), at installation; from then on the settings are the
 * user's, each on its own, with the extension staying as it is. An extension can read
 * them — with a permission, asked for when the user wants to see them — but neither
 * write them nor open the settings page they are on (docs/ARCHITECTURE.md, "Start
 * page"). A capability like `HostAccess`, chosen in `Bootstrap`.
 */
export interface BrowserPages {
  /** Where the browser keeps these settings, to be pasted into the address bar. */
  readonly settingsAddress: string;
  /** Null as long as the user hasn't allowed reading them. */
  now(): Promise<PagesNow | null>;
  /** Ask for that permission. Straight from a click handler, before anything is awaited. */
  request(): Promise<boolean>;
  /** `cb` runs whenever `now()` may have changed; returns what ends that. */
  watch(cb: () => void): () => void;
}

const PERMISSION = { permissions: ["browserSettings"] };

export class FirefoxPages implements BrowserPages {
  readonly settingsAddress = getConfig().extension.homeSettingsAddress;

  async now(): Promise<PagesNow | null> {
    const ext = webext();
    if (!(await ext.permissions?.contains(PERMISSION)) || !ext.browserSettings) return null;
    const { newTabPageOverride, homepageOverride } = ext.browserSettings;
    const [newTabs, home] = await Promise.all([newTabPageOverride.get({}), homepageOverride.get({})]);
    // By address, not by who set it: the user can also enter the page as the home page
    // by hand, alone or as one of several ("a|b").
    const own = ext.runtime.getURL("");
    const isOurs = ({ value }: { value: unknown }): boolean => String(value).split("|").some((url) => url.trim().startsWith(own));
    return { newTabs: isOurs(newTabs), home: isOurs(home) };
  }

  request(): Promise<boolean> {
    // No `await` before this call: it must stay inside the click's user gesture.
    return webext().permissions?.request(PERMISSION) ?? Promise.resolve(false);
  }

  watch(cb: () => void): () => void {
    const { permissions } = webext();
    const changed = (): void => cb();
    let settings: WebExtSettings | undefined;
    // The settings' own events exist only while the permission does.
    const listen = (): void => {
      if (settings || !webext().browserSettings) return;
      settings = webext().browserSettings;
      settings?.newTabPageOverride.onChange.addListener(changed);
      settings?.homepageOverride.onChange.addListener(changed);
    };
    const allowed = (): void => {
      listen();
      cb();
    };
    listen();
    permissions?.onAdded?.addListener(allowed);
    permissions?.onRemoved?.addListener(changed);
    return () => {
      settings?.newTabPageOverride.onChange.removeListener(changed);
      settings?.homepageOverride.onChange.removeListener(changed);
      permissions?.onAdded?.removeListener(allowed);
      permissions?.onRemoved?.removeListener(changed);
    };
  }
}

type WebExtSettings = NonNullable<ReturnType<typeof webext>["browserSettings"]>;

/**
 * Where the extension's page can be the browser's new-tab and home page and the user can
 * switch each back in the browser: Firefox on a computer. In the Chrome-family build the
 * manifest claims neither (there, undoing one disables the whole extension).
 */
export function selectBrowserPages(isDesktopFirefox: boolean): BrowserPages | null {
  if (!isDesktopFirefox) return null;
  return webext().runtime.getManifest?.().chrome_url_overrides?.newtab ? new FirefoxPages() : null;
}
