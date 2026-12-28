import type { ExtContext, ExtTab, WebExt } from "../platform/ext/webext.js";

/**
 * What every build's background does: show the dashboard when the toolbar icon
 * is clicked, and once right after a fresh install so the user lands on the
 * sign-in. In Firefox the page is also the new-tab page and the home page, from the
 * manifest and for as long as the user leaves it so in Firefox's settings; nothing
 * here opens or redirects a tab by itself. Listeners are registered synchronously,
 * at the top level of the background script, as event pages require.
 */
export function installBaseListeners(ext: WebExt): void {
  const address = ext.runtime.getURL("dashboard.html");

  /** The tab the page is open in already: in this window rather than in another. */
  const openOne = async (from?: ExtTab): Promise<ExtContext | undefined> => {
    const contexts = (await ext.runtime.getContexts?.({ contextTypes: ["TAB"] }).catch(() => [])) ?? [];
    const open = contexts.filter((c) => c.tabId >= 0 && c.incognito === (from?.incognito ?? false) && c.documentUrl?.startsWith(address));
    const here = open.filter((c) => c.windowId === from?.windowId);
    return here.find((c) => c.tabId === from?.id) ?? here[0] ?? open[0];
  };

  const showDashboard = async (from?: ExtTab): Promise<void> => {
    const there = await openOne(from);
    if (there && ext.tabs.update) {
      try {
        await ext.tabs.update(there.tabId, { active: true });
        if (there.windowId !== from?.windowId) await ext.windows?.update(there.windowId, { focused: true });
        return;
      } catch {
        // Closed in this very moment.
      }
    }
    await ext.tabs.create({ url: address });
  };

  ext.action?.onClicked.addListener((tab) => void showDashboard(tab));

  // Only a real first install — not updates (installing a newer .xpi over the
  // old one), browser updates, or re-enabling.
  ext.runtime.onInstalled?.addListener(({ reason }) => {
    if (reason === "install") void showDashboard();
  });
}
