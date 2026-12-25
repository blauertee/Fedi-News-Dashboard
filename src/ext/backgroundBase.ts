import type { WebExt } from "../platform/ext/webext.js";

/**
 * What every build's background does: open the dashboard when the toolbar icon
 * is clicked, and once right after a fresh install so the user lands on the
 * sign-in. The page itself is the browser's new-tab page (and, in Firefox, the
 * home page — both from the manifest). Listeners are registered synchronously,
 * at the top level of the background script, as event pages require.
 */
export function installBaseListeners(ext: WebExt): void {
  const openDashboard = (): void => {
    void ext.tabs.create({ url: ext.runtime.getURL("dashboard.html") });
  };

  ext.action?.onClicked.addListener(openDashboard);

  // Only a real first install — not updates (installing a newer .xpi over the
  // old one), browser updates, or re-enabling.
  ext.runtime.onInstalled?.addListener(({ reason }) => {
    if (reason === "install") openDashboard();
  });
}
