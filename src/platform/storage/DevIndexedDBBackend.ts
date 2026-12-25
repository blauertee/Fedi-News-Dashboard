import type { StorageBackend, Tier } from "./StorageBackend.js";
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

  set(tier: Tier, key: string, value: unknown): Promise<void> {
    return this.kv.set(compositeKey(tier, key), value);
  }

  delete(tier: Tier, key: string): Promise<void> {
    return this.kv.delete(compositeKey(tier, key));
  }

  async list(tier: Tier, prefix = ""): Promise<string[]> {
    const stripLength = `${tier}:`.length;
    return (await this.kv.keys(compositeKey(tier, prefix))).map((k) => k.slice(stripLength));
  }

  transactProfile(puts: ReadonlyMap<string, unknown>, deletes: readonly string[]): Promise<void> {
    return this.kv.transact(
      new Map([...puts].map(([key, value]) => [compositeKey("PROFILE", key), value])),
      deletes.map((key) => compositeKey("PROFILE", key)),
    );
  }
}

function compositeKey(tier: Tier, key: string): string {
  return `${tier}:${key}`;
}
