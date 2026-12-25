import type { NetBackend } from "../platform/net/NetBackend.js";
import { FetchNetBackend } from "../platform/net/FetchNetBackend.js";
import { CapacitorNetBackend } from "../platform/net/CapacitorNetBackend.js";
import { NetFacade } from "../platform/net/NetFacade.js";
import type { StorageBackend } from "../platform/storage/StorageBackend.js";
import { DevIndexedDBBackend } from "../platform/storage/DevIndexedDBBackend.js";
import { ExtensionBackend } from "../platform/storage/ExtensionBackend.js";
import { AndroidBackend } from "../platform/storage/AndroidBackend.js";
import { StorageFacade } from "../platform/storage/StorageFacade.js";
import { isExtension, webext } from "../platform/ext/webext.js";
import { isNative } from "../platform/native/capacitor.js";
import type { AuthFlow } from "../auth/AuthFlow.js";
import { WebRedirectAuthFlow, ExtensionAuthFlow, CapacitorAuthFlow } from "../auth/AuthFlow.js";
import type { Opener } from "../platform/open/Opener.js";
import { WebOpener, CapacitorBrowserOpener } from "../platform/open/Opener.js";
import type { LockRunner } from "../platform/sync/LockRunner.js";
import { selectLockRunner } from "../platform/sync/LockRunner.js";
import type { TabChannel } from "../platform/sync/TabChannel.js";
import { selectTabChannel } from "../platform/sync/TabChannel.js";
import type { HostAccess } from "../platform/ext/HostAccess.js";
import { selectHostAccess } from "../platform/ext/HostAccess.js";
import type { EmbedSupport } from "../platform/video/EmbedSupport.js";
import {
  ExtensionEmbedSupport,
  NativeEmbedSupport,
  PageEmbedSupport,
} from "../platform/video/EmbedSupport.js";
import type { FileTransfer } from "../platform/files/FileTransfer.js";
import { BrowserFileTransfer, UnsupportedFileTransfer } from "../platform/files/FileTransfer.js";
import { getConfig } from "../config/Config.js";

export interface Platform {
  net: NetFacade;
  storage: StorageFacade;
  authFlow: AuthFlow;
  opener: Opener;
  /** Cross-tab mutual exclusion (Web Locks, else an in-tab mutex). */
  locks: LockRunner;
  /** Opens a named cross-tab message channel (BroadcastChannel, else a no-op). */
  channel<M>(name: string): TabChannel<M>;
  /** The extension's withdrawable "read all websites" grant; null on other targets. */
  hostAccess: HostAccess | null;
  /** What the video player's provider iframes can do here (Referer, Android). */
  embeds: EmbedSupport;
  /** Saving a file for the user / picking one to load (profile backup). */
  files: FileTransfer;
  /**
   * The extension background refreshes the wall while no tab is open (the
   * Firefox build, whose manifest asks for `alarms`) — the Settings switch for
   * it is offered only then.
   */
  backgroundRefresh: boolean;
}

/**
 * The composition root and the ONLY place backends are chosen. Feature-detect
 * once at boot, pick a backend per seam, and hand the rest of the app the
 * facades + capabilities. Swapping targets (dev page -> extension -> Android)
 * happens here and nowhere else — that is what keeps the app portable by
 * construction.
 */
export function bootstrapPlatform(): Platform {
  const { app, net: netConfig } = getConfig();
  const storage = new StorageFacade(selectStorageBackend());
  const net = new NetFacade(selectNetBackend(), storage, {
    apiConcurrency: netConfig.apiConcurrency,
    scrapeConcurrency: netConfig.scrapeConcurrency,
    scrapePerHost: netConfig.scrapePerHost,
    userAgent: app.userAgent,
    apiTimeoutMs: netConfig.apiTimeoutMs,
    deadlineGraceMs: netConfig.deadlineGraceMs,
  });
  return {
    net,
    storage,
    authFlow: selectAuthFlow(),
    opener: selectOpener(),
    locks: selectLockRunner(),
    channel: <M>(name: string) => selectTabChannel<M>(name),
    hostAccess: selectHostAccess(!isNative() && isExtension()),
    embeds: selectEmbedSupport(),
    files: isNative() ? new UnsupportedFileTransfer() : new BrowserFileTransfer(),
    backgroundRefresh: hasBackgroundRefresh(),
  };
}

// Every selector tests `isNative()` first: the Android WebView is neither a
// plain page nor an extension, and `isExtension()` would not catch it.

function selectNetBackend(): NetBackend {
  // Android WebView needs the native bridge; dev page + extension share fetch.
  return isNative() ? new CapacitorNetBackend() : new FetchNetBackend();
}

function selectStorageBackend(): StorageBackend {
  // Android: Preferences (SECRET) + IndexedDB. Extension: isolated
  // storage.local + IndexedDB. Dev page: page-origin IndexedDB (zero isolation,
  // dev-only).
  if (isNative()) return new AndroidBackend();
  return isExtension() ? new ExtensionBackend() : new DevIndexedDBBackend();
}

function selectAuthFlow(): AuthFlow {
  // Android: Custom Tab + deep link. Extension: identity.launchWebAuthFlow
  // popup. Dev page: full-page redirect.
  if (isNative()) return new CapacitorAuthFlow();
  return isExtension() ? new ExtensionAuthFlow() : new WebRedirectAuthFlow();
}

function hasBackgroundRefresh(): boolean {
  if (isNative() || !isExtension()) return false;
  const permissions = webext().runtime.getManifest?.().permissions ?? [];
  return permissions.includes("alarms");
}

function selectOpener(): Opener {
  // Android: a Custom Tab over the app. Everywhere else: a new browser tab.
  return isNative() ? new CapacitorBrowserOpener() : new WebOpener();
}

function selectEmbedSupport(): EmbedSupport {
  // Android: no provider iframes (they could navigate the WebView away).
  // Extension: a tab-scoped Referer rule where a player needs one. Dev page /
  // standalone: an http(s) page sends its origin; file:// can't.
  if (isNative()) return new NativeEmbedSupport();
  if (isExtension()) return new ExtensionEmbedSupport();
  return new PageEmbedSupport(location.protocol === "http:" || location.protocol === "https:");
}
