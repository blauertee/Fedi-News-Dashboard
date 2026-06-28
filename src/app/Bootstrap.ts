import type { NetBackend } from "../platform/net/NetBackend.js";
import { FetchNetBackend } from "../platform/net/FetchNetBackend.js";
import { CapacitorNetBackend } from "../platform/net/CapacitorNetBackend.js";
import { NetFacade } from "../platform/net/NetFacade.js";
import type { StorageBackend } from "../platform/storage/StorageBackend.js";
import { DevIndexedDBBackend } from "../platform/storage/DevIndexedDBBackend.js";
import { StorageFacade } from "../platform/storage/StorageFacade.js";
import { DEFAULT_DISCOVERY_KNOBS } from "../config/settings.js";

const USER_AGENT =
  "FediNewsDashboard/0.1 (+https://github.com/blauertee/fedi-news-dashboard)";

export interface Platform {
  net: NetFacade;
  storage: StorageFacade;
}

/**
 * The composition root and the ONLY place backends are chosen. Feature-detect
 * once at boot, pick a backend per seam, and hand the rest of the app the two
 * facades. Swapping targets (dev page -> extension -> Android) happens here and
 * nowhere else — that is what keeps the app portable by construction.
 */
export function bootstrapPlatform(): Platform {
  const storage = new StorageFacade(selectStorageBackend());
  const net = new NetFacade(selectNetBackend(), storage, {
    concurrency: DEFAULT_DISCOVERY_KNOBS.concurrency,
    userAgent: USER_AGENT,
  });
  return { net, storage };
}

function selectNetBackend(): NetBackend {
  // Android WebView needs the native bridge; dev page + extension share fetch.
  const isNative = typeof (globalThis as Record<string, unknown>)["Capacitor"] !== "undefined";
  return isNative ? new CapacitorNetBackend() : new FetchNetBackend();
}

function selectStorageBackend(): StorageBackend {
  // TODO (Phase 2/3): detect extension (browser.storage) / Android (Capacitor).
  // Phase 1 is the dev page only.
  return new DevIndexedDBBackend();
}
