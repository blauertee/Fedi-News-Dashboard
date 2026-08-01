import type { NetBackend } from "../platform/net/NetBackend.js";
import { FetchNetBackend } from "../platform/net/FetchNetBackend.js";
import { CapacitorNetBackend } from "../platform/net/CapacitorNetBackend.js";
import { NetFacade } from "../platform/net/NetFacade.js";
import type { StorageBackend } from "../platform/storage/StorageBackend.js";
import { DevIndexedDBBackend } from "../platform/storage/DevIndexedDBBackend.js";
import { ExtensionBackend } from "../platform/storage/ExtensionBackend.js";
import { StorageFacade } from "../platform/storage/StorageFacade.js";
import { isExtension } from "../platform/ext/webext.js";
import type { AuthFlow } from "../auth/AuthFlow.js";
import { WebRedirectAuthFlow, ExtensionAuthFlow } from "../auth/AuthFlow.js";
import { getConfig } from "../config/Config.js";

export interface Platform {
  net: NetFacade;
  storage: StorageFacade;
  authFlow: AuthFlow;
}

/**
 * The composition root and the ONLY place backends are chosen. Feature-detect
 * once at boot, pick a backend per seam, and hand the rest of the app the
 * facades + capabilities. Swapping targets (dev page -> extension -> Android)
 * happens here and nowhere else — that is what keeps the app portable by
 * construction.
 */
export function bootstrapPlatform(): Platform {
  const { app, discovery } = getConfig();
  const storage = new StorageFacade(selectStorageBackend());
  const net = new NetFacade(selectNetBackend(), storage, {
    concurrency: discovery.concurrency,
    userAgent: app.userAgent,
  });
  return { net, storage, authFlow: selectAuthFlow() };
}

function selectNetBackend(): NetBackend {
  // Android WebView needs the native bridge; dev page + extension share fetch.
  const isNative = typeof (globalThis as Record<string, unknown>)["Capacitor"] !== "undefined";
  return isNative ? new CapacitorNetBackend() : new FetchNetBackend();
}

function selectStorageBackend(): StorageBackend {
  // Extension: isolated storage.local/sync + IndexedDB. Dev page: page-origin
  // IndexedDB (zero isolation, dev-only). (Android/Capacitor: Phase 3.)
  return isExtension() ? new ExtensionBackend() : new DevIndexedDBBackend();
}

function selectAuthFlow(): AuthFlow {
  // Extension: identity.launchWebAuthFlow popup. Dev page: full-page redirect.
  return isExtension() ? new ExtensionAuthFlow() : new WebRedirectAuthFlow();
}
