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
}
