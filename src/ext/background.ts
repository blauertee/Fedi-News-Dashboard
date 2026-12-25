import { webext } from "../platform/ext/webext.js";
import { installBaseListeners } from "./backgroundBase.js";

/**
 * The Chrome / Edge background (MV3 service worker): toolbar button and the
 * first-install tab, nothing else.
 *
 * There is deliberately **no background refresh** in this build (the Firefox
 * build has one — `background-firefox.ts`). A service worker has no
 * `DOMParser`, which the pipeline's metadata enricher needs to read article
 * pages. The way around it, an offscreen document (`chrome.offscreen`, reason
 * `DOM_PARSER`), can use only `chrome.runtime` — not `chrome.storage`, where
 * the sign-in lives (tier SECRET) — so it would need a storage proxy over
 * messaging plus the extra `offscreen` permission, and running the pipeline
 * without the enricher would build different stories than a tab does. On
 * Chrome the dashboard tab keeps refreshing itself when due, as before.
 */
installBaseListeners(webext());
