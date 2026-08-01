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

export interface WebExt {
  storage: { local: StorageArea; sync: StorageArea };
  identity: {
    launchWebAuthFlow(details: { url: string; interactive: boolean }): Promise<string>;
    getRedirectURL(path?: string): string;
  };
  tabs: { create(props: { url: string }): Promise<unknown> };
  action?: { onClicked: { addListener(cb: () => void): void } };
  runtime: { getURL(path: string): string };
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
