import type { StorageBackend, Tier, WriteGuard } from "./StorageBackend.js";
import { IdbKv } from "./IdbKv.js";
import { webext } from "../ext/webext.js";

/**
 * Browser-extension backend (Phase 2). Routes each tier to where it belongs:
 *   SECRET  -> `storage.local` (reachable by the extension's own pages but not
 *              by web pages / content scripts; that isolation, not encryption,
 *              is the real protection). Tiny (token + client creds).
 *   PROFILE -> IndexedDB (`fedi-news-profile`). The learned topic tree outgrows
 *              `storage.sync`'s hard caps (100 KB total / 8 KB per item, which
 *              `unlimitedStorage` cannot raise → `QuotaExceededError`), so the
 *              profile lives in local IndexedDB (quota-free under
 *              `unlimitedStorage`). Cross-device portability is via
 *              `StorageFacade.exportProfile`/`importProfile` (`profile.json`),
 *              not automatic sync.
 *   CACHE   -> IndexedDB (`fedi-news-cache`). Bulky, local-only.
 *
 * The `StorageFacade` layers schema revisions, export/import, and logout-wipe on
 * top of these primitives — this backend only decides *where* each tier lives.
 * PROFILE and CACHE use separate IndexedDB databases so logout-wipe (which clears
 * CACHE but keeps PROFILE) stays a clean per-database operation.
 */
export class ExtensionBackend implements StorageBackend {
  private readonly cache = new IdbKv("fedi-news-cache", "kv");
  private readonly profile = new IdbKv("fedi-news-profile", "kv");

  async get(tier: Tier, key: string): Promise<unknown | null> {
    const db = this.idb(tier);
    if (db) return db.get(key);
    const res = await this.local().get(key);
    return key in res ? (res[key] ?? null) : null;
  }

  async set(tier: Tier, key: string, value: unknown, guard?: WriteGuard): Promise<void> {
    const db = this.idb(tier);
    if (db) return db.set(key, value, guard);
    await this.local().set({ [key]: value });
  }

  async delete(tier: Tier, key: string, guard?: WriteGuard): Promise<void> {
    const db = this.idb(tier);
    if (db) return db.delete(key, guard);
    await this.local().remove(key);
  }

  async list(tier: Tier, prefix = ""): Promise<string[]> {
    const db = this.idb(tier);
    if (db) return db.keys(prefix);
    const all = await this.local().get(null); // every key in storage.local
    return Object.keys(all).filter((k) => k.startsWith(prefix));
  }

  replaceProfile(entries: ReadonlyMap<string, unknown>, keep: readonly string[]): Promise<void> {
    return this.profile.replace(entries, (key) => !keep.includes(key));
  }

  /** The IndexedDB store for a tier, or null for SECRET (→ `storage.local`). */
  private idb(tier: Tier): IdbKv | null {
    if (tier === "CACHE") return this.cache;
    if (tier === "PROFILE") return this.profile;
    return null;
  }

  private local(): { get(k: string | null): Promise<Record<string, unknown>>; set(i: Record<string, unknown>): Promise<void>; remove(k: string): Promise<void> } {
    return webext().storage.local;
  }
}
