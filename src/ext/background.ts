import { webext } from "../platform/ext/webext.js";

/**
 * The extension background (Chrome service worker / Firefox event page). Kept
 * intentionally minimal: the dashboard **page** runs the whole pipeline itself
 * (plain `fetch` + in-page `DOMParser`). The page is the browser's new-tab page
 * (and, in Firefox, the home page — both from the manifest), so the background
 * only has two jobs: open the dashboard when the toolbar icon is clicked, and
 * open it once right after a fresh install so the user lands on the sign-in.
 *
 * A later revision can add a `chrome.alarms` tick here to keep the wall warm and
 * write the cache for the dashboard tabs to paint — the refresh units
 * (`FeedRefresher`, `StatsUpdater`, `WallCacheStore`) are already DOM-free for
 * exactly this, and it would join the tabs' coordination as just another
 * context: hold `REFRESH_LOCK` for the cycle, write wall + last-refresh
 * timestamp, post on `WALL_CHANNEL` (`app/RefreshProtocol.ts`).
 */
const ext = webext();
const openDashboard = (): void => {
  void ext.tabs.create({ url: ext.runtime.getURL("dashboard.html") });
};

ext.action?.onClicked.addListener(openDashboard);

// Only a real first install — not updates (installing a newer .xpi over the old
// one), browser updates, or re-enabling.
ext.runtime.onInstalled?.addListener(({ reason }) => {
  if (reason === "install") openDashboard();
});
