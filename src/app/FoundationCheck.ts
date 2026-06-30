import type { Platform } from "./Bootstrap.js";

/** Outcome of one foundation probe. */
export interface CheckResult {
  name: string;
  ok: boolean;
  detail: string;
}

/**
 * Phase-1A self-check. Before any app logic exists, this proves the two seams
 * actually work on the dev page: a value round-trips through the storage facade
 * and a hard-coded cross-origin GET returns through the network facade. It is
 * the observable form of 1A's "Done when". The login view (`FediLogin`, 1B)
 * replaces it as the unauthenticated landing.
 *
 * DOM-free on purpose — it returns structured results so the caller renders
 * them and so it stays trivially testable.
 */
export class FoundationCheck {
  /** A public, CORS-enabled Mastodon endpoint — on-theme and reliable. */
  private static readonly PROBE_URL = "https://mastodon.social/api/v1/instance";

  constructor(private readonly platform: Platform) {}

  async run(): Promise<CheckResult[]> {
    return [await this.storageRoundTrip(), await this.crossOriginGet()];
  }

  private async storageRoundTrip(): Promise<CheckResult> {
    const name = "Storage round-trip (CACHE)";
    const key = "foundationCheck";
    const token = `ok-${Date.now()}`;
    try {
      await this.platform.storage.set("CACHE", key, token, 1);
      const read = await this.platform.storage.get<string>("CACHE", key, 1);
      await this.platform.storage.delete("CACHE", key);
      const ok = read === token;
      return {
        name,
        ok,
        detail: ok ? `wrote and read back "${token}"` : `mismatch: got ${String(read)}`,
      };
    } catch (err) {
      return { name, ok: false, detail: errorMessage(err) };
    }
  }

  private async crossOriginGet(): Promise<CheckResult> {
    const name = "Cross-origin GET (NetFacade)";
    try {
      const res = await this.platform.net.request({
        url: FoundationCheck.PROBE_URL,
        responseType: "json",
        timeoutMs: 8000,
      });
      if (!res.ok) return { name, ok: false, detail: `status ${res.status} from ${res.finalUrl}` };
      const body = await res.json<{ uri?: string; title?: string }>();
      return { name, ok: true, detail: `reached ${body.title ?? body.uri ?? "instance"} (status ${res.status})` };
    } catch (err) {
      return { name, ok: false, detail: errorMessage(err) };
    }
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
