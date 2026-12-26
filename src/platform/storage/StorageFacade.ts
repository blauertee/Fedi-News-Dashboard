import type { StorageBackend, Tier, WriteGuard } from "./StorageBackend.js";
import { PROFILE_EPOCH } from "./keys.js";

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
 * A PROFILE write was refused: since this page read the profile, a settings file
 * replaced it or signing out wiped it. What the page wanted to store builds on
 * the old one, so it must not get into the new one; reloading is the way on.
 */
export class ProfileReplacedError extends Error {
  constructor() {
    super("the profile was replaced since this page read it");
    this.name = "ProfileReplacedError";
  }
}

/** Which profile this page works with. An object, so a facade derived from another shares it. */
interface ProfileHold {
  /** The epoch the page started with (null: none stored); undefined until the profile is first used. */
  epoch?: Promise<string | null> | undefined;
  /** This page replaced or wiped the profile itself and is about to reload: no more writes. */
  retired: boolean;
  onReplaced?: () => void;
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
 *
 * **Profile epochs.** Loading a settings file and wiping the profile replace all
 * of PROFILE at once, while other tabs (and this one, until it reloads) still
 * hold what they read before: a late write — "not interested", a changed
 * setting — would put the old profile, or part of it, back. So each replacement
 * stores a new epoch along with the entries, every page remembers the epoch it
 * started with, and a PROFILE write goes through only while that is still the
 * stored one — compared inside the write's own transaction (`WriteGuard`).
 * Otherwise it fails with `ProfileReplacedError` and `onProfileReplaced` is
 * called. No store has to know about it.
 */
export class StorageFacade {
  private readonly profile: ProfileHold = { retired: false };

  constructor(private readonly backend: StorageBackend) {}

  /**
   * What to do when this page turns out to hold a profile that another one has
   * replaced: reload it (`main.ts`). Normally the `profileReplaced` broadcast has
   * done that already; this catches a page that missed it.
   */
  onProfileReplaced(handler: () => void): void {
    this.profile.onReplaced = handler;
  }

  /**
   * Start over with the profile as it is now — for a context that outlives a
   * replacement (the extension background, at the start of each run) and keeps
   * nothing it read before.
   */
  renewProfile(): void {
    this.profile.epoch = undefined;
    this.profile.retired = false;
  }

  /**
   * Read a value, validating its stored revision against `revision`. Returns
   * `null` if absent, or if the stored revision doesn't match — in which case the
   * stale entry is cleared so it reads as uninitialized next time too.
   */
  async get<T>(tier: Tier, key: string, revision: number): Promise<T | null> {
    // Before the value: read the other way round, an old value could pass as the new profile's.
    if (tier === "PROFILE") await this.epoch();
    const raw = await this.backend.get(tier, key);
    if (raw === null || raw === undefined) return null;
    if (isVersioned(raw) && raw.rev === revision) return raw.value as T;
    // Wrong revision or legacy/unwrapped data: discard and treat as missing.
    await this.delete(tier, key).catch((err) => {
      if (!(err instanceof ProfileReplacedError)) throw err; // else the entry isn't ours to clear
    });
    return null;
  }

  /** Persist a value tagged with its schema `revision`. */
  set(tier: Tier, key: string, value: unknown, revision: number): Promise<void> {
    const wrapped: Versioned<unknown> = { rev: revision, value };
    if (tier === "PROFILE") return this.guarded((guard) => this.backend.set(tier, key, wrapped, guard));
    return this.backend.set(tier, key, wrapped);
  }

  /** Read the unwrapped value without a revision check (inspection only). */
  async peek<T>(tier: Tier, key: string): Promise<T | null> {
    const raw = await this.backend.get(tier, key);
    if (raw === null || raw === undefined) return null;
    return (isVersioned(raw) ? raw.value : raw) as T;
  }

  delete(tier: Tier, key: string): Promise<void> {
    if (tier === "PROFILE") return this.guarded((guard) => this.backend.delete(tier, key, guard));
    return this.backend.delete(tier, key);
  }

  async list(tier: Tier, prefix?: string): Promise<string[]> {
    const keys = await this.backend.list(tier, prefix);
    // The epoch is bookkeeping, nobody's data.
    return tier === "PROFILE" ? keys.filter((key) => key !== PROFILE_EPOCH.key) : keys;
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
   * every other PROFILE key except those in `keep` is deleted, and the entries
   * are written with their revisions — in one storage transaction. A failed write
   * or a tab closed halfway therefore leaves the old profile exactly as it was,
   * never a mix or an empty one. Once it is in, neither this page nor any other
   * that read the old profile can write PROFILE until it reloads.
   */
  async importProfile(
    entries: ReadonlyMap<string, Versioned<unknown>>,
    keep: readonly string[] = [],
  ): Promise<void> {
    await this.replaceProfile(entries, keep);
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

  /** Drop the portable profile too (topic tree, blocked outlets, settings) — "wipe everything".
   *  Only the new epoch stays, a random mark that keeps other tabs from writing the old profile back. */
  async wipeProfile(): Promise<void> {
    await this.replaceProfile(new Map(), []);
  }

  private async replaceProfile(
    entries: ReadonlyMap<string, Versioned<unknown>>,
    keep: readonly string[],
  ): Promise<void> {
    const content = new Map<string, unknown>([...entries].map(([key, { rev, value }]) => [key, { rev, value }]));
    content.set(PROFILE_EPOCH.key, { rev: PROFILE_EPOCH.rev, value: newEpoch() });
    await this.backend.replaceProfile(content, keep);
    this.profile.retired = true;
  }

  /** The epoch this page works with, read once. */
  private epoch(): Promise<string | null> {
    const { profile } = this;
    if (!profile.epoch) {
      const reading = this.backend.get("PROFILE", PROFILE_EPOCH.key).then(epochOf);
      profile.epoch = reading;
      // An unreadable store: ask again next time.
      reading.catch(() => {
        if (profile.epoch === reading) profile.epoch = undefined;
      });
    }
    return profile.epoch;
  }

  /** A PROFILE write that only happens while this page's profile is still the stored one. */
  private async guarded(write: (guard: WriteGuard) => Promise<void>): Promise<void> {
    if (this.profile.retired) throw new ProfileReplacedError();
    const epoch = await this.epoch();
    try {
      await write({
        key: PROFILE_EPOCH.key,
        check: (stored) => {
          if (epochOf(stored) !== epoch) throw new ProfileReplacedError();
        },
      });
    } catch (err) {
      // Our own replacement reloads the page itself, after saying that it worked.
      if (err instanceof ProfileReplacedError && !this.profile.retired) this.profile.onReplaced?.();
      throw err;
    }
  }
}

/** The stored epoch, or null: the profile was never replaced. */
function epochOf(stored: unknown): string | null {
  return isVersioned(stored) && stored.rev === PROFILE_EPOCH.rev ? String(stored.value) : null;
}

/** 128 random bits: two replacements never share an epoch, whatever the clock says. */
function newEpoch(): string {
  return [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
}
