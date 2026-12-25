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
    await this.transact(new Map([[key, value]]), []);
  }

  async delete(key: string): Promise<void> {
    await this.transact(new Map(), [key]);
  }

  /**
   * Write and delete in one transaction — all of it or nothing. Settles with the
   * *transaction*, not its requests: a full disk may only show when it commits,
   * after every single request has reported success.
   */
  async transact(puts: ReadonlyMap<string, unknown>, deletes: readonly string[]): Promise<void> {
    const store = await this.store("readwrite");
    const tx = store.transaction;
    const done = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error ?? new Error("storage transaction aborted"));
    });
    try {
      for (const key of deletes) store.delete(key);
      for (const [key, value] of puts) store.put(value, key);
    } catch (err) {
      // e.g. an uncloneable value: undo what was queued before it.
      done.catch(() => undefined);
      tx.abort();
      throw err;
    }
    await done;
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
