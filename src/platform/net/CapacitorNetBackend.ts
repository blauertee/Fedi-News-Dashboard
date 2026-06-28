import type { NetBackend, NetRequest, NetResponse } from "./NetBackend.js";

/**
 * Android backend. The WebView's `fetch` is CORS-blocked, so requests go
 * through Capacitor's native HTTP plugin (`CapacitorHttp.request()`), which
 * adapts `{ data, status, headers, url }` onto `NetResponse`. Not wired up
 * until the Android target (Phase 3) — present so the seam is real from day one.
 */
export class CapacitorNetBackend implements NetBackend {
  request(_req: NetRequest): Promise<NetResponse> {
    throw new Error(
      "CapacitorNetBackend not implemented (Android target, Phase 3)",
    );
  }
}
