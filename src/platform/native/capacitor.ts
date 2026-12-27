/**
 * A minimal, typed view over the Capacitor APIs the app uses on Android. It is
 * read **lazily** from the global object, so merely importing this module is
 * harmless on the dev page / extension / standalone build (where no such global
 * exists) — only calling `capacitor()` requires a native context.
 *
 * This mirrors `platform/ext/webext.ts`, and for the same reason: the JS bundle
 * imports no `@capacitor/*` package. The dev page has no bundler and resolves
 * bare specifiers through the import map in `public/index.html`, which lists
 * only `tslog` — a static `import … from "@capacitor/core"` anywhere reachable
 * from `main.ts` would break it. The native bridge injects `window.Capacitor`
 * (and a proxy per registered plugin) before app JS runs, so reading the global
 * is both sufficient and the only cost-free option.
 *
 * The `@capacitor/*` packages are still real dependencies — Capacitor discovers
 * plugins from `package.json` and Gradle compiles them from `node_modules`. They
 * are just never imported by the web bundle. Don't "clean them up".
 */

/** `CapacitorHttp.request()` — the native HTTP stack, not subject to CORS. */
export interface NativeHttpOptions {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  data?: string;
  /**
   * "text" is decoded natively, always as UTF-8; "arraybuffer" arrives as base64, so that a
   * page can be decoded in the charset it declares. JSON and error pages are read the native
   * way whatever is asked for.
   */
  responseType?: "text" | "json" | "arraybuffer";
  connectTimeout?: number;
  readTimeout?: number;
}

export interface NativeHttpResponse {
  /** Already parsed to an object when the server sent JSON — see CapacitorNetBackend. */
  data: unknown;
  status: number;
  headers: Record<string, string>;
  /** The URL after redirects. */
  url: string;
}

/** `Preferences` — app-private SharedPreferences. Values are strings. */
export interface NativePreferences {
  get(options: { key: string }): Promise<{ value: string | null }>;
  set(options: { key: string; value: string }): Promise<void>;
  remove(options: { key: string }): Promise<void>;
  keys(): Promise<{ keys: string[] }>;
}

/** `Browser` — a Chrome Custom Tab over the app, not a WebView navigation. */
export interface NativeBrowser {
  open(options: { url: string }): Promise<void>;
  close(): Promise<void>;
  /** The Custom Tab is gone, whoever closed it. */
  addListener(event: "browserFinished", cb: () => void): NativeListener;
}

/**
 * Synchronous handle, NOT a promise — despite Capacitor's own TS types
 * advertising `Promise<PluginListenerHandle> & PluginListenerHandle`, the
 * on-device return value has no working `.then`. The hybrid type exists so
 * callers *don't* have to await/then it: call `.remove()` straight off the
 * return value.
 */
export interface NativeListener {
  remove(): void;
}

/** `App` — lifecycle, the Back key and the deep-link delivery used by the OAuth return. */
export interface NativeApp {
  /** An event nobody listened to is kept and handed to the next listener: a link from an earlier try, too. */
  addListener(event: "appUrlOpen", cb: (data: { url: string }) => void): NativeListener;
  /** With a listener Capacitor does nothing by itself on Back; without one it goes back in the page, and never leaves the app. */
  addListener(event: "backButton", cb: () => void): NativeListener;
  /** The URL that cold-started the app, when it was launched by a deep link. */
  getLaunchUrl(): Promise<{ url: string } | null>;
  /** To the background, as Back does it on the start screen of any app: what is on the page stays. */
  minimizeApp(): Promise<void>;
}

/** Capacitor's own `SystemBars`: status bar and gesture bar. */
export interface NativeSystemBars {
  /** What stands behind them: with "DARK" their symbols are light. */
  setStyle(options: { style: "DARK" | "LIGHT" }): Promise<void>;
  hide(options: Record<string, never>): Promise<void>;
  show(options: Record<string, never>): Promise<void>;
}

/** This app's own plugin (android/…/FileSaverPlugin.java): the system's "Save as …" window. */
export interface NativeFileSaver {
  /** `saved`: false if the person closed that window. */
  save(options: { name: string; mimeType: string; text: string }): Promise<{ saved: boolean }>;
}

export interface CapacitorGlobal {
  isNativePlatform?(): boolean;
  Plugins: {
    CapacitorHttp: { request(options: NativeHttpOptions): Promise<NativeHttpResponse> };
    Preferences: NativePreferences;
    Browser: NativeBrowser;
    App: NativeApp;
    SystemBars: NativeSystemBars;
    FileSaver: NativeFileSaver;
  };
}

function api(): CapacitorGlobal | null {
  const g = globalThis as Record<string, unknown>;
  return (g["Capacitor"] ?? null) as CapacitorGlobal | null;
}

/**
 * True only in the Android (Capacitor native) build.
 *
 * Deliberately `isNativePlatform()` and not a mere existence check: Capacitor
 * injects `window.Capacitor` on its *web* target too, so testing for the global
 * alone would pick the native backends in a plain browser.
 */
export function isNative(): boolean {
  const cap = api();
  return Boolean(cap?.isNativePlatform?.());
}

/** The Capacitor API surface; throws if called off a native platform. */
export function capacitor(): CapacitorGlobal {
  const cap = api();
  if (!cap) throw new Error("capacitor() called outside a native context");
  return cap;
}
