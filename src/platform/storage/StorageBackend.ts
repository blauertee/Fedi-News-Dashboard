/**
 * The storage seam. `tier` is a first-class argument: the active backend
 * decides where each tier physically lives and applies its policy (isolate
 * secrets, sync the profile, never export secrets). See README
 * "Client-side storage".
 */
export type Tier = "SECRET" | "PROFILE" | "CACHE";

/**
 * A condition on a PROFILE write, checked **inside the write's own
 * transaction**: `check` gets what is stored under `key` at that moment and
 * throws to call the whole write off (nothing is stored, the error is passed
 * on). Checking before the write instead would leave a gap for another tab.
 */
export interface WriteGuard {
  key: string;
  check(stored: unknown): void;
}

export interface StorageBackend {
  get(tier: Tier, key: string): Promise<unknown | null>;
  /** `guard` comes only with the PROFILE tier. */
  set(tier: Tier, key: string, value: unknown, guard?: WriteGuard): Promise<void>;
  /** `guard` comes only with the PROFILE tier. */
  delete(tier: Tier, key: string, guard?: WriteGuard): Promise<void>;
  list(tier: Tier, prefix?: string): Promise<string[]>;
  /**
   * Make `entries` the PROFILE tier's content, in one transaction: they are
   * written and every other key is deleted, except those in `keep` — either all
   * of it or nothing, also when the disk is full or the page is closed halfway.
   * What to delete is decided inside the transaction, so a key another tab just
   * added doesn't survive. PROFILE is IndexedDB on every target.
   */
  replaceProfile(entries: ReadonlyMap<string, unknown>, keep: readonly string[]): Promise<void>;
}
