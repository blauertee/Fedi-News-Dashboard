import type { StorageBackend, Tier } from "./StorageBackend.js";
import { IdbKv } from "./IdbKv.js";
import { webext } from "../ext/webext.js";

/**
 * Browser-extension backend (Phase 2). Routes each tier to where it belongs:
 *   SECRET  -> `storage.local` (reachable by the extension's own pages but not
 *              by web pages / content scripts; that isolation, not encryption,
 *              is the real protection)
 *   PROFILE -> `storage.sync` (cross-browser replication of the small profile)
 *   CACHE   -> IndexedDB (bulky, local-only; reuses the shared `IdbKv`)
 *
 * The `StorageFacade` layers schema revisions, export/import, and logout-wipe on
 * top of these four primitives — this backend only decides *where* each tier
 * physically lives.
 */
export class ExtensionBackend implements StorageBackend {
  private readonly cache = new IdbKv("fedi-news-cache", "kv");

  async get(tier: Tier, key: string): Promise<unknown | null> {
    if (tier === "CACHE") return this.cache.get(key);
    const res = await this.area(tier).get(key);
    return key in res ? (res[key] ?? null) : null;
  }

  async set(tier: Tier, key: string, value: unknown): Promise<void> {
    if (tier === "CACHE") return this.cache.set(key, value);
    await this.area(tier).set({ [key]: value });
  }

  async delete(tier: Tier, key: string): Promise<void> {
    if (tier === "CACHE") return this.cache.delete(key);
    await this.area(tier).remove(key);
  }

  async list(tier: Tier, prefix = ""): Promise<string[]> {
    if (tier === "CACHE") return this.cache.keys(prefix);
    const all = await this.area(tier).get(null); // every key in this storage area
    return Object.keys(all).filter((k) => k.startsWith(prefix));
  }

  private area(tier: Tier): { get(k: string | null): Promise<Record<string, unknown>>; set(i: Record<string, unknown>): Promise<void>; remove(k: string): Promise<void> } {
    return tier === "SECRET" ? webext().storage.local : webext().storage.sync;
  }
}
