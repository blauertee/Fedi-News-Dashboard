import type { StorageBackend, Tier, WriteGuard } from "./StorageBackend.js";
import { IdbKv } from "./IdbKv.js";
import { capacitor } from "../native/capacitor.js";

/**
 * Android backend (Capacitor). Structurally the same split as
 * `ExtensionBackend`, because the reasoning is the same:
 *   SECRET  -> `Preferences` (app-private SharedPreferences, reachable only by
 *              this app under the Android sandbox; that isolation, not
 *              encryption, is the real protection). Tiny (token + client creds).
 *   PROFILE -> IndexedDB (`fedi-news-profile`). The learned topic tree is far
 *              too big for a key-value preference store.
 *   CACHE   -> IndexedDB (`fedi-news-cache`). Bulky, local-only.
 *
 * IndexedDB works unchanged in the WebView, so both IDB tiers reuse `IdbKv`
 * verbatim. PROFILE and CACHE stay separate databases so logout-wipe (which
 * clears CACHE but keeps PROFILE) remains a clean per-database operation.
 *
 * Preferences stores strings only, so SECRET values are JSON-encoded here. That
 * is also why SECRET is a preference store rather than a Keystore-backed plugin:
 * `StorageFacade.wipeSession` and `exportProfile` need `list()`, and most secure
 * storage plugins cannot enumerate their keys — which would force a companion
 * key index just to make logout work. `Preferences.keys()` enumerates natively.
 */
export class AndroidBackend implements StorageBackend {
  private readonly cache = new IdbKv("fedi-news-cache", "kv");
  private readonly profile = new IdbKv("fedi-news-profile", "kv");

  async get(tier: Tier, key: string): Promise<unknown | null> {
    const db = this.idb(tier);
    if (db) return db.get(key);
    const { value } = await this.prefs().get({ key });
    if (value === null || value === undefined) return null;
    try {
      return JSON.parse(value);
    } catch {
      return null; // corrupt entry: treat as missing, like a revision mismatch
    }
  }

  async set(tier: Tier, key: string, value: unknown, guard?: WriteGuard): Promise<void> {
    const db = this.idb(tier);
    if (db) return db.set(key, value, guard);
    await this.prefs().set({ key, value: JSON.stringify(value) });
  }

  async delete(tier: Tier, key: string, guard?: WriteGuard): Promise<void> {
    const db = this.idb(tier);
    if (db) return db.delete(key, guard);
    await this.prefs().remove({ key });
  }

  /**
   * Keys are returned *without* any tier prefix and filtered by `prefix` — the
   * same contract `DevIndexedDBBackend` and `ExtensionBackend` implement, and
   * the one `StorageFacade.exportProfile`/`wipeSession` rely on.
   */
  async list(tier: Tier, prefix = ""): Promise<string[]> {
    const db = this.idb(tier);
    if (db) return db.keys(prefix);
    const { keys } = await this.prefs().keys();
    return keys.filter((k) => k.startsWith(prefix));
  }

  replaceProfile(entries: ReadonlyMap<string, unknown>, keep: readonly string[]): Promise<void> {
    return this.profile.replace(entries, (key) => !keep.includes(key));
  }

  /** The IndexedDB store for a tier, or null for SECRET (→ `Preferences`). */
  private idb(tier: Tier): IdbKv | null {
    if (tier === "CACHE") return this.cache;
    if (tier === "PROFILE") return this.profile;
    return null;
  }

  private prefs() {
    return capacitor().Plugins.Preferences;
  }
}
