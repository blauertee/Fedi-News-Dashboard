import type { CapacitorConfig } from "@capacitor/cli";

/**
 * Capacitor wraps the SAME web bundle the dev page and the extension run — the
 * Android target is a packaging step plus four backend implementations, not a
 * fork. `webDir` is produced by `scripts/build-android.mjs` (`make android`).
 */
const config: CapacitorConfig = {
  appId: "de.jakobheinrich.fedinews",
  appName: "Fedi News",
  webDir: "dist-android/www",

  server: {
    // MUST stay "https": a secure origin is what makes `crypto.subtle`
    // available, and auth/Pkce.ts needs it to derive the S256 code challenge.
    // On a plain http scheme login fails with an obscure error.
    androidScheme: "https",
  },

  plugins: {
    CapacitorHttp: {
      // Deliberately off. Enabling it monkey-patches global fetch/XHR to the
      // native stack, which would shadow `FetchNetBackend` *underneath* the
      // network facade. The app instead selects `CapacitorNetBackend` in
      // Bootstrap and calls `CapacitorHttp.request()` explicitly, so the seam
      // stays the single, visible place cross-origin access is granted.
      enabled: false,
    },
  },
};

export default config;
