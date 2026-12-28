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
import { ReaderOpener, supportsReaderTabs } from "../platform/open/ReaderOpener.js";
import type { DataConsent } from "../platform/ext/DataConsent.js";
import { selectLocationConsent } from "../platform/ext/DataConsent.js";
import { StartPagePrefs } from "../startpage/StartPagePrefs.js";
import type { LockRunner } from "../platform/sync/LockRunner.js";
import { selectLockRunner } from "../platform/sync/LockRunner.js";
import type { TabChannel } from "../platform/sync/TabChannel.js";
import { selectTabChannel } from "../platform/sync/TabChannel.js";
import type { HostAccess } from "../platform/ext/HostAccess.js";
import { selectHostAccess } from "../platform/ext/HostAccess.js";
import type { BrowserPages } from "../platform/ext/BrowserPages.js";
import { selectBrowserPages } from "../platform/ext/BrowserPages.js";
import type { WebSearch } from "../platform/ext/WebSearch.js";
import { selectWebSearch } from "../platform/ext/WebSearch.js";
import type { TopSites } from "../platform/ext/TopSites.js";
import { selectTopSites } from "../platform/ext/TopSites.js";
import type { EmbedSupport } from "../platform/video/EmbedSupport.js";
import {
  ExtensionEmbedSupport,
  NativeEmbedSupport,
  PageEmbedSupport,
} from "../platform/video/EmbedSupport.js";
import type { FileTransfer } from "../platform/files/FileTransfer.js";
import { BrowserFileTransfer, NativeFileTransfer } from "../platform/files/FileTransfer.js";
import { InAppReaderOpener } from "../platform/open/InAppReaderOpener.js";
import { NativeBackKey, type BackKey } from "../platform/back/BackKey.js";
import { NativeDeviceBars, type DeviceBars } from "../platform/native/DeviceBars.js";
import { pageUserAgent } from "../platform/native/pageUserAgent.js";
import { getConfig } from "../config/Config.js";

export interface Platform {
  net: NetFacade;
  storage: StorageFacade;
  authFlow: AuthFlow;
  opener: Opener;
  /** The same opener where articles open in the app's own reading view: the page hands it that view. Null: elsewhere. */
  inAppReader: InAppReaderOpener | null;
  /** The phone's Back key (Android); null where Back is a browser's. */
  backKey: BackKey | null;
  /** The phone's status and gesture bar (Android); null in a browser. */
  deviceBars: DeviceBars | null;
  /** Cross-tab mutual exclusion (Web Locks, else an in-tab mutex). */
  locks: LockRunner;
  /** Opens a named cross-tab message channel (BroadcastChannel, else a no-op). */
  channel<M>(name: string): TabChannel<M>;
  /** The extension's withdrawable "read all websites" grant; null on other targets. */
  hostAccess: HostAccess | null;
  /** The browser's settings for new tabs and the home page (Firefox on a computer); null on other targets. */
  browserPages: BrowserPages | null;
  /** A search with the browser's search engine, for the field in a new tab; null on targets that are no new tab. */
  webSearch: WebSearch | null;
  /** The sites the user visits most, for the same new tab; null likewise. */
  topSites: TopSites | null;
  /** What the video player's provider iframes can do here (Referer, Android). */
  embeds: EmbedSupport;
  /** Saving a file for the user / picking one to load (profile backup). */
  files: FileTransfer;
  /**
   * The extension background refreshes the news while no tab is open (the
   * Firefox build, whose manifest asks for `alarms`) — the Settings switch for
   * it is offered only then.
   */
  backgroundRefresh: boolean;
  /**
   * Where articles can open as plain text: in the browser's reader view (Firefox on a
   * computer), in the app's own reading view (Android), or not at all. The switch for it is
   * offered only if they can.
   */
  readerView: "browser" | "app" | null;
  /** Consent to send the weather town's rough position (Firefox asks; elsewhere the click is the consent). */
  locationConsent: DataConsent;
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
    ...(isNative() ? { pageUserAgent: pageUserAgent(navigator.userAgent, netConfig.appUserAgentPlatform) } : {}),
    apiTimeoutMs: netConfig.apiTimeoutMs,
    deadlineGraceMs: netConfig.deadlineGraceMs,
  });
  const inAppReader = isNative() ? selectInAppReader(storage) : null;
  const readerTabs = !isNative() && isExtension() && supportsReaderTabs();
  return {
    net,
    storage,
    authFlow: selectAuthFlow(storage),
    opener: inAppReader ?? selectOpener(net, storage, readerTabs),
    inAppReader,
    backKey: isNative() ? new NativeBackKey() : null,
    deviceBars: isNative() ? new NativeDeviceBars() : null,
    locks: selectLockRunner(),
    channel: <M>(name: string) => selectTabChannel<M>(name),
    hostAccess: selectHostAccess(!isNative() && isExtension()),
    browserPages: selectBrowserPages(readerTabs), // reader tabs, too, are only in Firefox on a computer
    webSearch: selectWebSearch(readerTabs),
    topSites: selectTopSites(readerTabs),
    embeds: selectEmbedSupport(),
    files: isNative() ? new NativeFileTransfer() : new BrowserFileTransfer(),
    backgroundRefresh: hasBackgroundRefresh(),
    readerView: inAppReader ? "app" : readerTabs ? "browser" : null,
    locationConsent: selectLocationConsent(!isNative() && isExtension()),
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

function selectAuthFlow(storage: StorageFacade): AuthFlow {
  // Android: Custom Tab + deep link. Extension: identity.launchWebAuthFlow
  // popup. Dev page: full-page redirect.
  if (isNative()) return new CapacitorAuthFlow();
  return isExtension() ? new ExtensionAuthFlow() : new WebRedirectAuthFlow(storage);
}

function hasBackgroundRefresh(): boolean {
  if (isNative() || !isExtension()) return false;
  const permissions = webext().runtime.getManifest?.().permissions ?? [];
  return permissions.includes("alarms");
}

/** Android: a Custom Tab over the app — and articles in the app's own reading view, if wanted. */
function selectInAppReader(storage: StorageFacade): InAppReaderOpener {
  const prefs = new StartPagePrefs(storage);
  return new InAppReaderOpener({ outside: new CapacitorBrowserOpener(), enabled: () => prefs.readerView() });
}

function selectOpener(net: NetFacade, storage: StorageFacade, readerTabs: boolean): Opener {
  // A new browser tab — in Firefox on a computer with articles in the reader view, if wanted.
  if (!readerTabs) return new WebOpener();
  const prefs = new StartPagePrefs(storage);
  return new ReaderOpener({ tabs: webext().tabs, net, enabled: () => prefs.readerView() });
}

function selectEmbedSupport(): EmbedSupport {
  // Android: like a web page, but in frames that can't lead away from the app.
  // Extension: a tab-scoped Referer rule where a player needs one. Dev page /
  // standalone: an http(s) page sends its origin; file:// can't.
  if (isNative()) return new NativeEmbedSupport();
  if (isExtension()) return new ExtensionEmbedSupport();
  return new PageEmbedSupport(location.protocol === "http:" || location.protocol === "https:");
}
