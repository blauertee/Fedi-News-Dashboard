import { webext } from "../platform/ext/webext.js";

/**
 * The extension background (Chrome service worker / Firefox event page). Kept
 * intentionally minimal: the dashboard **page** runs the whole pipeline itself
 * (plain `fetch` + in-page `DOMParser`), so the background only needs to open
 * the dashboard when the toolbar icon is clicked. A later revision can add a
 * `chrome.alarms` tick here to keep the wall warm and write the cache for a
 * popup to paint — the refresh units (`FeedRefresher`, `StatsUpdater`,
 * `WallCacheStore`) are already DOM-free for exactly this.
 */
const ext = webext();

ext.action?.onClicked.addListener(() => {
  void ext.tabs.create({ url: ext.runtime.getURL("dashboard.html") });
});
