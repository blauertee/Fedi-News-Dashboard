import type { StorageBackend, Tier } from "./StorageBackend.js";

/** Versioned shape for `profile.json` export/import. */
export interface ProfileExport {
  version: number;
  profile: Record<string, unknown>;
}

/**
 * The storage half of the two-seam architecture. The app and pipeline call this
 * exclusively and never touch a concrete store. A new target is a new backend,
 * not a rewrite. `export`/`import` and logout-wipe are written once here.
 */
export class StorageFacade {
  constructor(private readonly backend: StorageBackend) {}

  async get<T>(tier: Tier, key: string): Promise<T | null> {
    return (await this.backend.get(tier, key)) as T | null;
  }

  set(tier: Tier, key: string, value: unknown): Promise<void> {
    return this.backend.set(tier, key, value);
  }

  delete(tier: Tier, key: string): Promise<void> {
    return this.backend.delete(tier, key);
  }

  list(tier: Tier, prefix?: string): Promise<string[]> {
    return this.backend.list(tier, prefix);
  }

  /** Export the portable PROFILE tier. Secrets and cache are never exported. */
  async exportProfile(): Promise<ProfileExport> {
    const keys = await this.list("PROFILE");
    const profile: Record<string, unknown> = {};
    for (const key of keys) profile[key] = await this.get("PROFILE", key);
    return { version: 1, profile };
  }

  async importProfile(data: ProfileExport): Promise<void> {
    for (const [key, value] of Object.entries(data.profile)) {
      await this.set("PROFILE", key, value);
    }
  }

  /** Logout wipe: drop secrets and cache; keep the portable profile. */
  async wipeSession(): Promise<void> {
    for (const key of await this.list("SECRET")) await this.delete("SECRET", key);
    for (const key of await this.list("CACHE")) await this.delete("CACHE", key);
  }
}
