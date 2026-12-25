/**
 * Just enough IndexedDB for `src/platform/storage/IdbKv.ts` in the node tests:
 * databases with one key/value store each, shared by everything that opens
 * them (as tabs of one browser share them). What matters here is faithful:
 * transactions run one after the other in the order they were created, requests
 * inside one in order, a transaction commits once it has no request left, and
 * `abort()` undoes all of it. Everything else is left out.
 */
export function fakeIndexedDB() {
  const databases = new Map();
  const later = (fn) => setImmediate(fn);

  class Transaction {
    constructor(db) {
      this.db = db;
      this.error = null;
      this.requests = [];
      this.finished = false;
      const before = db.last;
      db.last = new Promise((release) => (this.release = release));
      // A task later: whoever created it still gets to ask for something first.
      void before.then(() =>
        later(() => {
          this.undo = new Map(db.data);
          this.next();
        }),
      );
    }

    next() {
      if (this.finished) return;
      const request = this.requests.shift();
      if (!request) {
        this.finished = true;
        this.release();
        this.oncomplete?.({ target: this });
        return;
      }
      later(() => {
        if (this.finished) return;
        request.result = request.run();
        request.onsuccess?.({ target: request });
        // `onsuccess` may have asked for more, or aborted.
        this.next();
      });
    }

    abort() {
      if (this.finished) throw new DOMException("finished", "InvalidStateError");
      this.finished = true;
      this.db.data = this.undo ?? this.db.data;
      later(() => {
        this.release();
        this.onabort?.({ target: this });
      });
    }

    objectStore() {
      const ask = (run) => {
        if (this.finished) throw new DOMException("finished", "TransactionInactiveError");
        const request = { run, onsuccess: null };
        this.requests.push(request);
        return request;
      };
      return {
        transaction: this,
        get: (key) => ask(() => structuredClone(this.db.data.get(key))),
        getAllKeys: () => ask(() => [...this.db.data.keys()].sort()),
        delete: (key) => ask(() => void this.db.data.delete(key)),
        put: (value, key) => {
          const copy = structuredClone(value); // throws at once, as the real one
          return ask(() => void this.db.data.set(key, copy));
        },
      };
    }
  }

  return {
    /** What a database holds, for the checks: a plain copy. */
    dump: (name) => Object.fromEntries(databases.get(name)?.data ?? []),
    open(name) {
      const request = {};
      later(() => {
        const isNew = !databases.has(name);
        if (isNew) databases.set(name, { data: new Map(), last: Promise.resolve() });
        const db = databases.get(name);
        request.result = { createObjectStore() {}, transaction: () => new Transaction(db) };
        if (isNew) request.onupgradeneeded?.({ target: request });
        request.onsuccess?.({ target: request });
      });
      return request;
    },
  };
}
