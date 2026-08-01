/**
 * A tiny promise wrapper over a single IndexedDB key/value object store, shared
 * by the dev-page backend (all tiers) and the extension backend (CACHE tier).
 * Keys are opaque strings; callers namespace them (e.g. `tier:key`).
 */
export class IdbKv {
  private dbPromise: Promise<IDBDatabase> | null = null;

  constructor(
    private readonly dbName: string,
    private readonly storeName: string,
  ) {}

  async get(key: string): Promise<unknown | null> {
    const store = await this.store("readonly");
    return (await toPromise(store.get(key))) ?? null;
  }

  async set(key: string, value: unknown): Promise<void> {
    const store = await this.store("readwrite");
    await toPromise(store.put(value, key));
  }

  async delete(key: string): Promise<void> {
    const store = await this.store("readwrite");
    await toPromise(store.delete(key));
  }

  /** All stored keys that start with `prefix` (full keys, not stripped). */
  async keys(prefix = ""): Promise<string[]> {
    const store = await this.store("readonly");
    const keys = (await toPromise(store.getAllKeys())) as IDBValidKey[];
    return keys.map(String).filter((k) => k.startsWith(prefix));
  }

  private db(): Promise<IDBDatabase> {
    if (!this.dbPromise) {
      this.dbPromise = new Promise((resolve, reject) => {
        const req = indexedDB.open(this.dbName, 1);
        req.onupgradeneeded = () => req.result.createObjectStore(this.storeName);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }
    return this.dbPromise;
  }

  private async store(mode: IDBTransactionMode): Promise<IDBObjectStore> {
    const db = await this.db();
    return db.transaction(this.storeName, mode).objectStore(this.storeName);
  }
}

function toPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
