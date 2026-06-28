import type { StorageBackend, Tier } from "./StorageBackend.js";

/**
 * Browser-extension backend (Phase 2). Routes each tier to where it belongs:
 *   SECRET  -> `storage.local` (a context page JS can't reach; that isolation,
 *              not encryption, is the real protection)
 *   PROFILE -> `storage.sync` (cross-browser replication)
 *   CACHE   -> IndexedDB
 * Present so the seam is real now; implemented when the extension lands.
 */
export class ExtensionBackend implements StorageBackend {
  get(_tier: Tier, _key: string): Promise<unknown | null> {
    throw new Error("ExtensionBackend not implemented (Phase 2)");
  }

  set(_tier: Tier, _key: string, _value: unknown): Promise<void> {
    throw new Error("ExtensionBackend not implemented (Phase 2)");
  }

  delete(_tier: Tier, _key: string): Promise<void> {
    throw new Error("ExtensionBackend not implemented (Phase 2)");
  }

  list(_tier: Tier, _prefix?: string): Promise<string[]> {
    throw new Error("ExtensionBackend not implemented (Phase 2)");
  }
}
