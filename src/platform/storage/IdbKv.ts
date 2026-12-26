import type { WriteGuard } from "./StorageBackend.js";

/** Wraps the continuation of a request inside a transaction: what it throws aborts the transaction. */
type Step = <T>(then: (result: T) => void) => (event: Event) => void;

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

  async set(key: string, value: unknown, guard?: WriteGuard): Promise<void> {
    await this.transact((store) => void store.put(value, key), guard);
  }

  async delete(key: string, guard?: WriteGuard): Promise<void> {
    await this.transact((store) => void store.delete(key), guard);
  }

  /** Write `puts` and delete every other key `drop` names — all of it or nothing. */
  async replace(puts: ReadonlyMap<string, unknown>, drop: (key: string) => boolean): Promise<void> {
    await this.transact((store, step) => {
      store.getAllKeys().onsuccess = step((keys: IDBValidKey[]) => {
        for (const key of keys) if (!puts.has(String(key)) && drop(String(key))) store.delete(key);
        for (const [key, value] of puts) store.put(value, key);
      });
    });
  }

  /**
   * Run `change` in one transaction, after `guard` (if any) has passed inside
   * that same transaction. Settles with the *transaction*, not its requests: a
   * full disk may only show when it commits, after every single request has
   * reported success. Whatever `change`, one of its `step`s or the guard throws
   * undoes everything and is what the caller gets.
   */
  private async transact(change: (store: IDBObjectStore, step: Step) => void, guard?: WriteGuard): Promise<void> {
    const store = await this.store("readwrite");
    const tx = store.transaction;
    let failure: unknown;
    const attempt = (fn: () => void): void => {
      try {
        fn();
      } catch (err) {
        // e.g. an uncloneable value: undo what was queued before it.
        failure = err;
        tx.abort();
      }
    };
    const step: Step = (then) => (event) => attempt(() => then((event.target as IDBRequest).result as Parameters<typeof then>[0]));
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(failure ?? tx.error ?? new Error("storage transaction aborted"));
      attempt(() => {
        if (!guard) return change(store, step);
        store.get(guard.key).onsuccess = step((stored: unknown) => {
          guard.check(stored ?? null);
          change(store, step);
        });
      });
    });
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
