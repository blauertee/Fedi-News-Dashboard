import { webext } from "./webext.js";

/**
 * Firefox's built-in consent for data an add-on sends somewhere, declared in the
 * manifest (`data_collection_permissions`). The weather glance sends a town's
 * approximate position, Firefox's category `locationInfo`. It is declared
 * **optional**: not part of the install prompt, not granted by default, no new
 * question when an existing installation updates — Firefox asks when the
 * feature is switched on, and the person can take it back on the add-on's
 * page. A capability like `HostAccess`, chosen in `Bootstrap`; targets without
 * such a consent count the person's own click as theirs.
 */
export interface DataConsent {
  granted(): Promise<boolean>;
  /** Ask (at once resolved if already granted). Straight from a click handler, before any await. */
  request(): Promise<boolean>;
}

/** The manifest's category for the weather town. */
const LOCATION = "locationInfo";

export class FirefoxLocationConsent implements DataConsent {
  async granted(): Promise<boolean> {
    return (await webext().permissions?.contains({ data_collection: [LOCATION] })) ?? false;
  }

  request(): Promise<boolean> {
    // No `await` before this call: it must stay inside the click's user gesture.
    return webext().permissions?.request({ data_collection: [LOCATION] }) ?? Promise.resolve(false);
  }
}

/** No separate consent on this target. */
export class ImpliedConsent implements DataConsent {
  granted(): Promise<boolean> {
    return Promise.resolve(true);
  }
  request(): Promise<boolean> {
    return Promise.resolve(true);
  }
}

/** Firefox's consent where the manifest declares the category, else none to ask for. */
export function selectLocationConsent(isExtension: boolean): DataConsent {
  const declared = isExtension
    ? webext().runtime.getManifest?.().browser_specific_settings?.gecko?.data_collection_permissions?.optional
    : undefined;
  return declared?.includes(LOCATION) ? new FirefoxLocationConsent() : new ImpliedConsent();
}
