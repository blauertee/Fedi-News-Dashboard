import type { StorageBackend, Tier } from "./StorageBackend.js";

/**
 * Static dev-page backend: every tier in page-origin IndexedDB, keyed by
 * `tier:key`. Zero isolation between tiers — acceptable ONLY because the dev
 * profile already runs with web-security disabled and never holds a real
 * account. Never the production storage for secrets.
 */
export class DevIndexedDBBackend implements StorageBackend {
  private static readonly DB_NAME = "fedi-news-dashboard";
  private static readonly STORE = "kv";
  private dbPromise: Promise<IDBDatabase> | null = null;

  async get(tier: Tier, key: string): Promise<unknown | null> {
    const store = await this.store("readonly");
    return (await toPromise(store.get(compositeKey(tier, key)))) ?? null;
  }

  async set(tier: Tier, key: string, value: unknown): Promise<void> {
    const store = await this.store("readwrite");
    await toPromise(store.put(value, compositeKey(tier, key)));
  }

  async delete(tier: Tier, key: string): Promise<void> {
    const store = await this.store("readwrite");
    await toPromise(store.delete(compositeKey(tier, key)));
  }

  async list(tier: Tier, prefix = ""): Promise<string[]> {
    const store = await this.store("readonly");
    const keys = (await toPromise(store.getAllKeys())) as IDBValidKey[];
    const wanted = compositeKey(tier, prefix);
    const stripLength = `${tier}:`.length;
    return keys
      .map(String)
      .filter((k) => k.startsWith(wanted))
      .map((k) => k.slice(stripLength));
  }

  private db(): Promise<IDBDatabase> {
    if (!this.dbPromise) {
      this.dbPromise = new Promise((resolve, reject) => {
        const req = indexedDB.open(DevIndexedDBBackend.DB_NAME, 1);
        req.onupgradeneeded = () =>
          req.result.createObjectStore(DevIndexedDBBackend.STORE);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }
    return this.dbPromise;
  }

  private async store(mode: IDBTransactionMode): Promise<IDBObjectStore> {
    const db = await this.db();
    return db
      .transaction(DevIndexedDBBackend.STORE, mode)
      .objectStore(DevIndexedDBBackend.STORE);
  }
}

function compositeKey(tier: Tier, key: string): string {
  return `${tier}:${key}`;
}

function toPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
