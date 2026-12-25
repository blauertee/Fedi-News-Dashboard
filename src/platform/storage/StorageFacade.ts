import type { StorageBackend, Tier } from "./StorageBackend.js";

/** On-disk wrapper: every stored value carries the schema revision it was written with. */
export interface Versioned<T> {
  rev: number;
  value: T;
}

export function isVersioned(v: unknown): v is Versioned<unknown> {
  return (
    typeof v === "object" &&
    v !== null &&
    typeof (v as { rev?: unknown }).rev === "number" &&
    "value" in (v as object)
  );
}

/**
 * The storage half of the two-seam architecture. The app and pipeline call this
 * exclusively and never touch a concrete store. A new target is a new backend,
 * not a rewrite. `export`/`import` and logout-wipe are written once here.
 *
 * **Schema revisions.** Every value is wrapped with the `revision` it was written
 * with. Reads pass the *expected* revision; on a mismatch (or legacy/unwrapped
 * data) the entry is cleared and treated as uninitialized — the caller falls back
 * to its defaults. Bump a stored object's revision whenever its shape changes;
 * see `AGENTS.md`.
 */
export class StorageFacade {
  constructor(private readonly backend: StorageBackend) {}

  /**
   * Read a value, validating its stored revision against `revision`. Returns
   * `null` if absent, or if the stored revision doesn't match — in which case the
   * stale entry is cleared so it reads as uninitialized next time too.
   */
  async get<T>(tier: Tier, key: string, revision: number): Promise<T | null> {
    const raw = await this.backend.get(tier, key);
    if (raw === null || raw === undefined) return null;
    if (isVersioned(raw) && raw.rev === revision) return raw.value as T;
    // Wrong revision or legacy/unwrapped data: discard and treat as missing.
    await this.backend.delete(tier, key);
    return null;
  }

  /** Persist a value tagged with its schema `revision`. */
  set(tier: Tier, key: string, value: unknown, revision: number): Promise<void> {
    const wrapped: Versioned<unknown> = { rev: revision, value };
    return this.backend.set(tier, key, wrapped);
  }

  /** Read the unwrapped value without a revision check (inspection only). */
  async peek<T>(tier: Tier, key: string): Promise<T | null> {
    const raw = await this.backend.get(tier, key);
    if (raw === null || raw === undefined) return null;
    return (isVersioned(raw) ? raw.value : raw) as T;
  }

  delete(tier: Tier, key: string): Promise<void> {
    return this.backend.delete(tier, key);
  }

  list(tier: Tier, prefix?: string): Promise<string[]> {
    return this.backend.list(tier, prefix);
  }

  /**
   * The raw PROFILE entries for `keys` (revision wrappers intact), for the
   * profile export. Generic iteration, so it reads the backend copy rather than
   * a revisioned `get`; absent and unwrapped (legacy) entries are left out.
   * Policy — which keys are portable, which revisions are current — belongs to
   * the caller (`app/ProfileTransfer.ts`). Secrets and cache are never read.
   */
  async exportProfile(keys: readonly string[]): Promise<Map<string, Versioned<unknown>>> {
    const out = new Map<string, Versioned<unknown>>();
    for (const key of keys) {
      const raw = await this.backend.get("PROFILE", key);
      if (isVersioned(raw)) out.set(key, { rev: raw.rev, value: raw.value });
    }
    return out;
  }

  /**
   * Replace the PROFILE tier with `entries` (already validated by the caller):
   * every existing PROFILE key except those in `keep` is deleted, then the
   * entries are written with their revisions. If any step fails, the previous
   * profile is put back as it was (best effort) and the error rethrown, so a
   * failed import never leaves a half-replaced profile behind.
   */
  async importProfile(
    entries: ReadonlyMap<string, Versioned<unknown>>,
    keep: readonly string[] = [],
  ): Promise<void> {
    const existing = await this.list("PROFILE");
    const before = new Map<string, unknown>();
    for (const key of existing) before.set(key, await this.backend.get("PROFILE", key));
    try {
      for (const key of existing) {
        if (!keep.includes(key)) await this.backend.delete("PROFILE", key);
      }
      for (const [key, entry] of entries) {
        await this.backend.set("PROFILE", key, { rev: entry.rev, value: entry.value });
      }
    } catch (err) {
      for (const key of await this.list("PROFILE").catch(() => [] as string[])) {
        if (!before.has(key)) await this.backend.delete("PROFILE", key).catch(() => undefined);
      }
      for (const [key, raw] of before) {
        await this.backend.set("PROFILE", key, raw).catch(() => undefined);
      }
      throw err;
    }
  }

  /** Logout wipe: drop secrets and cache; keep the portable profile. */
  async wipeSession(): Promise<void> {
    for (const key of await this.list("SECRET")) await this.delete("SECRET", key);
    await this.wipeCache();
  }

  /** Drop everything recomputable (the wall, cursors, counts). */
  async wipeCache(): Promise<void> {
    for (const key of await this.list("CACHE")) await this.delete("CACHE", key);
  }

  /** Drop the portable profile too (topic tree, blocked outlets, settings) — "wipe everything". */
  async wipeProfile(): Promise<void> {
    for (const key of await this.list("PROFILE")) await this.delete("PROFILE", key);
  }
}
