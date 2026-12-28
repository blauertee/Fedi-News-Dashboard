import { webext } from "./webext.js";

/**
 * A search with the engine the user has set in the browser. The page hands over the text and the
 * browser does the rest: the page neither knows an address of the engine nor sends it anything. A
 * capability like `HostAccess`, chosen in `Bootstrap`.
 */
export interface WebSearch {
  /** What the browser calls that engine; null if it doesn't say. */
  engineName(): Promise<string | null>;
  /** Show the results for `text` in this tab. */
  search(text: string): Promise<void>;
  /** Whether a host name ends like one on the internet ("heise.de", not "node.js"); null: this browser can't tell. */
  hasKnownEnding(host: string): boolean | null;
}

export class FirefoxSearch implements WebSearch {
  async engineName(): Promise<string | null> {
    const ext = webext();
    // A private window may have another engine, and that one isn't told.
    if (ext.extension?.inIncognitoContext) return null;
    return (await ext.search?.get())?.find((engine) => engine.isDefault)?.name ?? null;
  }

  async search(text: string): Promise<void> {
    const { tabs, search } = webext();
    const tabId = (await tabs.getCurrent?.())?.id; // not whichever tab is in front by then
    await search!.query({ text, ...(tabId === undefined ? {} : { tabId }) });
  }

  hasKnownEnding(host: string): boolean | null {
    const { publicSuffix } = webext();
    if (!publicSuffix) return null;
    try {
      return publicSuffix.getKnownSuffix(host) !== null && !publicSuffix.isKnownSuffix(host);
    } catch {
      return false; // no host name at all
    }
  }
}

/** Where the manifest asks for it: Firefox on a computer, whose new tab has the field. */
export function selectWebSearch(isDesktopFirefox: boolean): WebSearch | null {
  return isDesktopFirefox && webext().runtime.getManifest?.().permissions?.includes("search") ? new FirefoxSearch() : null;
}
