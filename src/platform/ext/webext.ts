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

/** What `permissions.contains/request` take and `onAdded/onRemoved` report. */
export interface PermissionSet {
  origins?: string[];
  permissions?: string[];
}

export interface WebExt {
  storage: { local: StorageArea; sync: StorageArea };
  identity: {
    launchWebAuthFlow(details: { url: string; interactive: boolean }): Promise<string>;
    getRedirectURL(path?: string): string;
  };
  tabs: { create(props: { url: string }): Promise<unknown> };
  action?: { onClicked: WebExtEvent<[]> };
  runtime: {
    getURL(path: string): string;
    /** `reason` is "install", "update", "browser_update", … */
    onInstalled?: WebExtEvent<[details: { reason: string; temporary?: boolean }]>;
    /** A browser profile with the extension installed started. */
    onStartup?: WebExtEvent<[]>;
    getManifest?(): { permissions?: string[] };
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
