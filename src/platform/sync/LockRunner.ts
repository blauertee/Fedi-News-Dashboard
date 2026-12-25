/**
 * Cross-context mutual exclusion — the seam that lets several dashboard tabs
 * (and, later, the extension's background event page) agree that only one of
 * them runs a refresh at a time.
 *
 * The real implementation is the Web Locks API (`navigator.locks`): a named
 * lock shared by every same-origin context — pages, workers, the extension's
 * service worker — and released automatically if the holder closes or crashes.
 * Where it is missing, `LocalLockRunner` degrades to an in-context mutex: tabs
 * may then overlap, which is still correct (the persisted last-refresh time
 * double-check in `RefreshScheduler` keeps the overlap to rare races), only
 * wasteful.
 */

export interface LockOptions {
  /**
   * `true`: don't wait — if another context holds the lock, return
   * `{ acquired: false }` at once. `false`/unset: queue until it is free.
   */
  ifAvailable?: boolean;
}

export type LockResult<T> = { acquired: true; value: T } | { acquired: false };

export interface LockRunner {
  /** Run `fn` while holding the named lock (released when `fn` settles). */
  run<T>(name: string, fn: () => Promise<T>, opts?: LockOptions): Promise<LockResult<T>>;
}

/** The subset of the Web Locks `LockManager` this seam uses (injectable for tests). */
export interface WebLockManagerLike {
  request<T>(
    name: string,
    options: { ifAvailable?: boolean; mode?: "exclusive" | "shared" },
    callback: (lock: unknown) => Promise<T>,
  ): Promise<T>;
}

/** Web Locks backend: the lock is shared by every same-origin context. */
export class WebLockRunner implements LockRunner {
  constructor(private readonly locks: WebLockManagerLike) {}

  async run<T>(name: string, fn: () => Promise<T>, opts: LockOptions = {}): Promise<LockResult<T>> {
    return this.locks.request<LockResult<T>>(
      name,
      { mode: "exclusive", ifAvailable: opts.ifAvailable ?? false },
      async (lock) => {
        // `ifAvailable` hands the callback `null` when someone else holds it.
        if (lock === null) return { acquired: false };
        return { acquired: true, value: await fn() };
      },
    );
  }
}

/** Fallback when Web Locks is unavailable: exclusive within this context only. */
export class LocalLockRunner implements LockRunner {
  private readonly held = new Map<string, Promise<void>>();

  async run<T>(name: string, fn: () => Promise<T>, opts: LockOptions = {}): Promise<LockResult<T>> {
    while (this.held.has(name)) {
      if (opts.ifAvailable) return { acquired: false };
      await this.held.get(name);
    }
    let release!: () => void;
    this.held.set(name, new Promise<void>((r) => (release = r)));
    try {
      return { acquired: true, value: await fn() };
    } finally {
      this.held.delete(name);
      release();
    }
  }
}

/** Web Locks if this context has them, else the in-context fallback. */
export function selectLockRunner(): LockRunner {
  const locks = (globalThis as { navigator?: { locks?: WebLockManagerLike } }).navigator?.locks;
  return locks && typeof locks.request === "function"
    ? new WebLockRunner(locks)
    : new LocalLockRunner();
}
