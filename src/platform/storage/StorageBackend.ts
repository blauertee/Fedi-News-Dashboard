/**
 * The storage seam. `tier` is a first-class argument: the active backend
 * decides where each tier physically lives and applies its policy (isolate
 * secrets, sync the profile, never export secrets). See README
 * "Client-side storage".
 */
export type Tier = "SECRET" | "PROFILE" | "CACHE";

export interface StorageBackend {
  get(tier: Tier, key: string): Promise<unknown | null>;
  set(tier: Tier, key: string, value: unknown): Promise<void>;
  delete(tier: Tier, key: string): Promise<void>;
  list(tier: Tier, prefix?: string): Promise<string[]>;
  /**
   * Write `puts` and delete `deletes` in the PROFILE tier as one transaction:
   * either all of it is stored or nothing changed — also when the disk is full
   * or the page is closed halfway. PROFILE is IndexedDB on every target.
   */
  transactProfile(puts: ReadonlyMap<string, unknown>, deletes: readonly string[]): Promise<void>;
}
