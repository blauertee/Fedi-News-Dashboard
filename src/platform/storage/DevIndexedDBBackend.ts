import type { StorageBackend, Tier, WriteGuard } from "./StorageBackend.js";
import { IdbKv } from "./IdbKv.js";

/**
 * Static dev-page backend: every tier in page-origin IndexedDB, keyed by
 * `tier:key`. Zero isolation between tiers — acceptable ONLY because the dev
 * profile already runs with web-security disabled and never holds a real
 * account. Never the production storage for secrets.
 */
export class DevIndexedDBBackend implements StorageBackend {
  private readonly kv = new IdbKv("fedi-news-dashboard", "kv");

  get(tier: Tier, key: string): Promise<unknown | null> {
    return this.kv.get(compositeKey(tier, key));
  }

  set(tier: Tier, key: string, value: unknown, guard?: WriteGuard): Promise<void> {
    return this.kv.set(compositeKey(tier, key), value, inTier(tier, guard));
  }

  delete(tier: Tier, key: string, guard?: WriteGuard): Promise<void> {
    return this.kv.delete(compositeKey(tier, key), inTier(tier, guard));
  }

  async list(tier: Tier, prefix = ""): Promise<string[]> {
    const stripLength = `${tier}:`.length;
    return (await this.kv.keys(compositeKey(tier, prefix))).map((k) => k.slice(stripLength));
  }

  replaceProfile(entries: ReadonlyMap<string, unknown>, keep: readonly string[]): Promise<void> {
    const kept = keep.map((key) => compositeKey("PROFILE", key));
    return this.kv.replace(
      new Map([...entries].map(([key, value]) => [compositeKey("PROFILE", key), value])),
      // The one store holds every tier: only the profile's keys are at stake.
      (key) => key.startsWith(compositeKey("PROFILE", "")) && !kept.includes(key),
    );
  }
}

/** The guard with its key as this backend stores it. */
function inTier(tier: Tier, guard?: WriteGuard): WriteGuard | undefined {
  return guard && { ...guard, key: compositeKey(tier, guard.key) };
}

function compositeKey(tier: Tier, key: string): string {
  return `${tier}:${key}`;
}
