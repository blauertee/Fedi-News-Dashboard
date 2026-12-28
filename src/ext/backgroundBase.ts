import type { ExtContext, ExtTab, WebExt } from "../platform/ext/webext.js";

/**
 * What every build's background does: show the dashboard when the toolbar icon
 * is clicked, and once right after a fresh install so the user lands on the
 * sign-in. In Firefox new tabs and the home page are the extension's as well, from the
 * manifest and for as long as the user leaves it so in Firefox's settings: a page of their
 * own, `newtab.html`, with search and sites above the same news. The button always leads to
 * the full page. Nothing here opens or redirects a tab by itself. Listeners are registered
 * synchronously, at the top level of the background script, as event pages require.
 */
export function installBaseListeners(ext: WebExt): void {
  const address = ext.runtime.getURL("dashboard.html");
  const newTab = ext.runtime.getURL("newtab.html");

  /** Tabs of this kind of window that show `page`. */
  const showing = async (page: string, from?: ExtTab): Promise<ExtContext[]> => {
    const contexts = (await ext.runtime.getContexts?.({ contextTypes: ["TAB"] }).catch(() => [])) ?? [];
    return contexts.filter((c) => c.tabId >= 0 && c.incognito === (from?.incognito ?? false) && c.documentUrl?.startsWith(page));
  };

  /** The tab the full page is open in already: in this window rather than in another. */
  const openOne = async (from?: ExtTab): Promise<ExtContext | undefined> => {
    const open = await showing(address, from);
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
    // Pressed on a new tab of ours: that becomes the full page, rather than staying behind.
    if (from?.id !== undefined && ext.tabs.update && (await showing(newTab, from)).some((c) => c.tabId === from.id)) {
      const isDone = await ext.tabs.update(from.id, { url: address }).then(() => true, () => false);
      if (isDone) return;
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
