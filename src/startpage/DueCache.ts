import type { StorageFacade } from "../platform/storage/StorageFacade.js";

/** What is kept: the last good value, and when it was last tried. */
interface Entry<T> {
  /** What the value belongs to (a place, a clip id); another subject starts afresh. */
  subject: string;
  value: T | null;
  /** When `value` was fetched (epoch ms); null without one. */
  fetchedAt: number | null;
  triedAt: number;
  failed: boolean;
}

/**
 * One CACHE value that a refresh cycle renews when it is due. Unlike
 * `discovery/TtlCache` it keeps the last good value through failures (better
 * this morning's forecast than none) and remembers the failed attempt, so an
 * unreachable service isn't asked again on every tick. Shared by all tabs and
 * the background through storage.
 */
export class DueCache<T> {
  constructor(
    private readonly storage: StorageFacade,
    private readonly key: string,
    private readonly revision: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** The last good value for `subject`, however old, with its age basis. */
  async read(subject: string): Promise<{ value: T; fetchedAt: number } | null> {
    const e = await this.entry(subject);
    return e?.value != null && e.fetchedAt !== null ? { value: e.value, fetchedAt: e.fetchedAt } : null;
  }

  /** Whether `subject` should be fetched now. */
  async isDue(subject: string, ttlMs: number, negativeTtlMs: number): Promise<boolean> {
    const e = await this.entry(subject);
    if (!e) return true;
    const age = this.now() - e.triedAt;
    // A negative age was written while the clock was wrong: it says nothing.
    return age < 0 || age >= (e.failed ? negativeTtlMs : ttlMs);
  }

  async store(subject: string, value: T): Promise<void> {
    const at = this.now();
    await this.write({ subject, value, fetchedAt: at, triedAt: at, failed: false });
  }

  /** Remember a failed attempt; the last good value stays. */
  async storeFailure(subject: string): Promise<void> {
    const e = await this.entry(subject);
    await this.write({ subject, value: e?.value ?? null, fetchedAt: e?.fetchedAt ?? null, triedAt: this.now(), failed: true });
  }

  clear(): Promise<void> {
    return this.storage.delete("CACHE", this.key);
  }

  private async entry(subject: string): Promise<Entry<T> | null> {
    const e = await this.storage.get<Entry<T>>("CACHE", this.key, this.revision);
    return e?.subject === subject ? e : null;
  }

  private write(entry: Entry<T>): Promise<void> {
    return this.storage.set("CACHE", this.key, entry, this.revision);
  }
}
