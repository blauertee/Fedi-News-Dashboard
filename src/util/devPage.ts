import { isNative } from "../platform/native/capacitor.js";

/**
 * True only on the no-bundler dev page served from `localhost`/`127.0.0.1`.
 *
 * The Android build is excluded explicitly: Capacitor serves the bundle from
 * `https://localhost`, so the hostname alone can't tell it apart. The extension
 * (`chrome-extension://<id>`) and the standalone `file://` build never match.
 * Outside a browser (e.g. `npm test` under Node) this is false.
 *
 * Safe to call at module load: it depends on nothing that `loadConfig` sets up,
 * and the Capacitor bridge injects `window.Capacitor` before app JS runs.
 */
export function isDevPage(): boolean {
  if (typeof window === "undefined" || typeof location === "undefined") return false;
  if (isNative()) return false;
  const host = location.hostname;
  return host === "localhost" || host === "127.0.0.1";
}
