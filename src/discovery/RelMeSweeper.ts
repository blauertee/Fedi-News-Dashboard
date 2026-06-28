import type { NetFacade } from "../platform/net/NetFacade.js";
import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import type { DiscoveryKnobs } from "../config/settings.js";

export interface VerifiedHandle {
  domain: string;
  /** `user@instance`. */
  handle: string;
}

/**
 * Fetches each domain's homepage and keeps only those exposing a fediverse
 * verification link. The expensive part of Discover (N homepage fetches), so it
 * leans on the NetFacade pool: head-only `Range` read first, full-GET fallback
 * when the capped read finds nothing, per-host throttle, negative-TTL cache.
 */
export class RelMeSweeper {
  constructor(
    private readonly net: NetFacade,
    private readonly storage: StorageFacade,
    private readonly knobs: DiscoveryKnobs,
  ) {}

  async sweep(_domains: string[]): Promise<VerifiedHandle[]> {
    void this.net;
    void this.storage;
    void this.knobs;
    throw new Error("RelMeSweeper.sweep not implemented (Phase 1F)");
  }

  /** Scan raw HTML for `rel="me"` links/anchors and `fediverse:creator` meta. */
  parseHandles(_html: string): string[] {
    throw new Error("RelMeSweeper.parseHandles not implemented (Phase 1F)");
  }
}
