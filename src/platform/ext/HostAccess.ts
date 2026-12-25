import { webext } from "./webext.js";
import { getConfig } from "../../config/Config.js";

/**
 * Whether the app may read every website — what article details (title,
 * picture, summary, read off the linked page) need from inside the extension.
 * Granted at install, but the user can withdraw it later (Firefox: the add-on's
 * Permissions tab; Chrome: "Site access"), after which those page reads fail
 * silently. A capability like the others, chosen in `Bootstrap`: only the
 * extension has one (the dev page, standalone build and Android don't ask).
 */
export interface HostAccess {
  /** True when every origin in `extension.hostOrigins` is granted. */
  granted(): Promise<boolean>;
  /**
   * Ask the browser to grant them again; resolves with the outcome. Browsers
   * only show the prompt for a user gesture, so this must be called directly
   * from a click handler, before anything is awaited.
   */
  request(): Promise<boolean>;
  /** `cb` runs whenever the grant may have changed (added or removed anywhere). */
  onChange(cb: () => void): void;
}

/** The WebExtension `permissions` API behind `HostAccess`. */
export class WebExtHostAccess implements HostAccess {
  async granted(): Promise<boolean> {
    const perms = webext().permissions;
    if (!perms) return true; // nothing to check against: assume the manifest's grant
    return perms.contains({ origins: getConfig().extension.hostOrigins });
  }

  request(): Promise<boolean> {
    const perms = webext().permissions;
    if (!perms) return Promise.resolve(true);
    // No `await` before this call: it must stay inside the click's user gesture.
    return perms.request({ origins: getConfig().extension.hostOrigins });
  }

  onChange(cb: () => void): void {
    const perms = webext().permissions;
    perms?.onAdded?.addListener(() => cb());
    perms?.onRemoved?.addListener(() => cb());
  }
}

/** The extension's host-access capability, or null where there is nothing to grant. */
export function selectHostAccess(isExtension: boolean): HostAccess | null {
  return isExtension && webext().permissions ? new WebExtHostAccess() : null;
}
