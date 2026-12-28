/**
 * A minimal, typed view over the WebExtension APIs the app uses (Chrome MV3 and
 * Firefox). It is read **lazily** from the global object, so merely importing
 * this module is harmless on the dev page / standalone build (where no such
 * global exists) — only calling `webext()` requires an extension context.
 *
 * We deliberately avoid `webextension-polyfill`: Chrome's MV3 `chrome.*` APIs
 * already return promises, and skipping the dependency keeps the no-bundler dev
 * page's import map untouched (no new bare specifier to resolve).
 */

interface StorageArea {
  get(keys: string | string[] | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}

interface WebExtEvent<A extends unknown[]> {
  addListener(cb: (...args: A) => void): void;
  removeListener(cb: (...args: A) => void): void;
}

/** The subset of a declarativeNetRequest rule the app writes. */
export interface DnrRule {
  id: number;
  priority: number;
  action: {
    type: "modifyHeaders";
    requestHeaders: { header: string; operation: "set" | "remove"; value?: string }[];
  };
  condition: { urlFilter: string; resourceTypes: string[]; tabIds?: number[]; initiatorDomains?: string[] };
}

/** What `permissions.contains/request` take and `onAdded/onRemoved` report. */
export interface PermissionSet {
  origins?: string[];
  permissions?: string[];
  /** Firefox: data categories from the manifest's `data_collection_permissions`. */
  data_collection?: string[];
}

/** One of Firefox's settings an extension may read (with the `browserSettings` permission). */
interface ReadableSetting {
  get(details: Record<string, never>): Promise<{ value: unknown }>;
  onChange: WebExtEvent<[]>;
}

/** A page of the extension that is open somewhere (`runtime.getContexts`). */
export interface ExtContext {
  documentUrl?: string;
  /** -1 where it is in no tab. */
  tabId: number;
  windowId: number;
  incognito: boolean;
}

/** What the app reads of its own manifest. */
export interface ExtManifest {
  permissions?: string[];
  optional_permissions?: string[];
  chrome_url_overrides?: { newtab?: string };
  browser_specific_settings?: {
    gecko?: { data_collection_permissions?: { required?: string[]; optional?: string[] } };
  };
}

/** The subset of a tab the app looks at. `url` is set only for sites the extension may access. */
export interface ExtTab {
  id?: number;
  url?: string;
  windowId?: number;
  incognito?: boolean;
}

export interface WebExt {
  storage: { local: StorageArea; sync: StorageArea };
  identity: {
    launchWebAuthFlow(details: { url: string; interactive: boolean }): Promise<string>;
    getRedirectURL(path?: string): string;
  };
  tabs: {
    /**
     * None of these needs the "tabs" permission. `openInReaderMode` is
     * Firefox's; Chrome rejects unknown properties, so only pass it where
     * `toggleReaderMode` exists (see `platform/open/ReaderOpener.ts`).
     */
    create(props: { url: string; openerTabId?: number; openInReaderMode?: boolean }): Promise<ExtTab | undefined>;
    /** The tab this extension page is showing in (no "tabs" permission needed). */
    getCurrent?(): Promise<ExtTab | undefined>;
    get?(id: number): Promise<ExtTab>;
    /** `loadReplace` (Firefox): the new page takes the old one's place in the tab's history. */
    update?(id: number, props: { url?: string; loadReplace?: boolean; active?: boolean }): Promise<unknown>;
    /** Fires for every tab; without access to its site only the load status is reported. */
    onUpdated?: WebExtEvent<[id: number, change: { status?: string }]>;
    /** Firefox only — its presence tells that reader mode exists. */
    toggleReaderMode?(id?: number): Promise<void>;
  };
  /**
   * Header rules (MV3). Only session rules are used — they live in memory and
   * are gone with the browser session — through the warning-free
   * `declarativeNetRequestWithHostAccess` permission, which needs host access
   * to the request's URL (the manifest's `<all_urls>`).
   */
  declarativeNetRequest?: {
    updateSessionRules(options: { removeRuleIds?: number[]; addRules?: DnrRule[] }): Promise<void>;
  };
  /** `tab`: the one the button was clicked over. */
  action?: { onClicked: WebExtEvent<[tab?: ExtTab]> };
  /** Not on a phone. */
  windows?: { update(id: number, props: { focused: boolean }): Promise<unknown> };
  /** Firefox, and only while the optional permission `browserSettings` is granted. Both are read-only. */
  browserSettings?: { newTabPageOverride: ReadableSetting; homepageOverride: ReadableSetting };
  /** Firefox, with the permission `search`, about which nobody is asked. */
  search?: {
    get(): Promise<{ name: string; isDefault: boolean }[]>;
    /** With the default engine, in the tab `tabId`. */
    query(query: { text: string; tabId?: number }): Promise<void>;
  };
  /** Firefox, and only while the optional permission `topSites` is granted. */
  topSites?: {
    get(options: { newtab?: boolean; includePinned?: boolean; includeFavicon?: boolean; limit?: number }): Promise<{ type?: "url" | "search"; url: string; title?: string; favicon?: string | null }[]>; // with `newtab` there may be nulls among them
  };
  /** Firefox from 153 on, with the permission `publicSuffix`, about which nobody is asked. Throws for what is no host name. */
  publicSuffix?: { getKnownSuffix(host: string): string | null; isKnownSuffix(host: string): boolean };
  extension?: { inIncognitoContext?: boolean };
  runtime: {
    getURL(path: string): string;
    /** The extension's own open pages; needs no permission. */
    getContexts?(filter: { contextTypes: string[] }): Promise<ExtContext[]>;
    /** `reason` is "install", "update", "browser_update", … */
    onInstalled?: WebExtEvent<[details: { reason: string; temporary?: boolean }]>;
    /** A browser profile with the extension installed started. */
    onStartup?: WebExtEvent<[]>;
    getManifest?(): ExtManifest;
    /** A cheap no-op API call (the background's keep-alive). */
    getPlatformInfo?(): Promise<unknown>;
  };
  /** Present only when the manifest asks for `alarms` (the Firefox build). */
  alarms?: {
    create(
      name: string,
      info: { when?: number; delayInMinutes?: number; periodInMinutes?: number },
    ): void | Promise<void>;
    get(name: string): Promise<{ name: string; scheduledTime: number } | undefined>;
    onAlarm: WebExtEvent<[alarm: { name: string; scheduledTime: number }]>;
  };
  /** Present only when the manifest asks for `idle` (not on Firefox for Android). */
  idle?: {
    queryState(detectionIntervalInSeconds: number): Promise<"active" | "idle" | "locked">;
    setDetectionInterval(seconds: number): void;
    onStateChanged: WebExtEvent<[state: "active" | "idle" | "locked"]>;
  };
  /**
   * Optional-permission control. Host permissions are granted at install but
   * the user can withdraw them later (Firefox's add-on page, Chrome's site
   * access) — `request` must run inside a click handler, before any `await`.
   */
  permissions?: {
    contains(perms: PermissionSet): Promise<boolean>;
    request(perms: PermissionSet): Promise<boolean>;
    /** Give an optional one back. */
    remove?(perms: PermissionSet): Promise<boolean>;
    onAdded?: WebExtEvent<[perms: PermissionSet]>;
    onRemoved?: WebExtEvent<[perms: PermissionSet]>;
  };
}

function api(): WebExt | null {
  const g = globalThis as Record<string, unknown>;
  return (g["browser"] ?? g["chrome"] ?? null) as WebExt | null;
}

/** True when running inside a browser-extension context (has `storage.local`). */
export function isExtension(): boolean {
  const ext = api();
  return Boolean(ext?.storage?.local);
}

/** The extension API surface; throws if called outside an extension. */
export function webext(): WebExt {
  const ext = api();
  if (!ext) throw new Error("webext() called outside an extension context");
  return ext;
}
