import type { StorageFacade } from "../platform/storage/StorageFacade.js";

/** A cached value and when it was written (epoch ms). */
interface Stamped<T> {
  at: number;
  value: T;
}

/** Still fresh? A negative age was written while the clock was wrong: it says nothing. */
function within(age: number, ttlMs: number): boolean {
  return age >= 0 && age <= ttlMs;
}

/**
 * A single CACHE-tier value with an age limit — Discover's result lists
 * (Wikidata per language, publisher directories) are reused for a while so
 * reopening the panel costs no requests. Revisioned like every stored value
 * (AGENTS.md rule 4): the revision covers the `{ at, value }` wrapper and the
 * value's shape together.
 */
export class TtlCache<T> {
  constructor(
    private readonly storage: StorageFacade,
    private readonly key: string,
    private readonly revision: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** The value if present and younger than `ttlMs`, else null. */
  async get(ttlMs: number): Promise<T | null> {
    const stamped = await this.storage.get<Stamped<T>>("CACHE", this.key, this.revision);
    if (!stamped || !within(this.now() - stamped.at, ttlMs)) return null;
    return stamped.value;
  }

  /** The value however old it is, or null — for when asking again failed. */
  async getStale(): Promise<T | null> {
    return (await this.storage.get<Stamped<T>>("CACHE", this.key, this.revision))?.value ?? null;
  }

  async set(value: T): Promise<void> {
    await this.storage.set("CACHE", this.key, { at: this.now(), value } satisfies Stamped<T>, this.revision);
  }
}

/**
 * Many small entries (one per account address) under one CACHE key, each with
 * its own age and a separate, shorter age limit for negative entries ("not
 * found"). Loaded once, kept in memory, written back by `flush()`; capped at
 * `maxEntries` (oldest dropped first).
 */
export class TtlMap<T> {
  private entries: Record<string, Stamped<T | null>> | null = null;
  private dirty = false;

  constructor(
    private readonly storage: StorageFacade,
    private readonly key: string,
    private readonly revision: number,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * `undefined` = unknown or expired (ask again); `null` = a remembered
   * negative; otherwise the value.
   */
  async get(id: string, ttlMs: number, negativeTtlMs: number): Promise<T | null | undefined> {
    const entry = (await this.load())[id];
    if (!entry) return undefined;
    const age = this.now() - entry.at;
    return within(age, entry.value === null ? negativeTtlMs : ttlMs) ? entry.value : undefined;
  }

  async set(id: string, value: T | null): Promise<void> {
    (await this.load())[id] = { at: this.now(), value };
    this.dirty = true;
  }

  /** Every id with an entry, expired or not. */
  async keys(): Promise<string[]> {
    return Object.keys(await this.load());
  }

  /** Forget one entry (it turned out to be wrong). */
  async remove(id: string): Promise<void> {
    delete (await this.load())[id];
    this.dirty = true;
  }

  /** Persist pending changes, keeping the newest `maxEntries`. */
  async flush(maxEntries: number): Promise<void> {
    if (!this.dirty || !this.entries) return;
    const kept = Object.entries(this.entries)
      .sort((a, b) => b[1].at - a[1].at)
      .slice(0, Math.max(0, maxEntries));
    this.entries = Object.fromEntries(kept);
    this.dirty = false;
    await this.storage.set("CACHE", this.key, this.entries, this.revision);
  }

  private async load(): Promise<Record<string, Stamped<T | null>>> {
    if (!this.entries) {
      this.entries = (await this.storage.get<Record<string, Stamped<T | null>>>("CACHE", this.key, this.revision)) ?? {};
    }
    return this.entries;
  }
}
