import type { StorageBackend, Tier } from "./StorageBackend.js";

/**
 * Android backend (Phase 3, Capacitor). SECRET -> OS Keystore secure storage;
 * PROFILE/CACHE -> IndexedDB/Preferences. The facade already admits it with no
 * app changes; present so the route stays open.
 */
export class AndroidBackend implements StorageBackend {
  get(_tier: Tier, _key: string): Promise<unknown | null> {
    throw new Error("AndroidBackend not implemented (Phase 3)");
  }

  set(_tier: Tier, _key: string, _value: unknown): Promise<void> {
    throw new Error("AndroidBackend not implemented (Phase 3)");
  }

  delete(_tier: Tier, _key: string): Promise<void> {
    throw new Error("AndroidBackend not implemented (Phase 3)");
  }

  list(_tier: Tier, _prefix?: string): Promise<string[]> {
    throw new Error("AndroidBackend not implemented (Phase 3)");
  }
}
