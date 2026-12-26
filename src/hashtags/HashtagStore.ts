import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import type { LockRunner } from "../platform/sync/LockRunner.js";
import { HASHTAG_FOLLOW } from "../platform/storage/keys.js";
import { INITIAL_HASHTAG_STATE, type HashtagState } from "./state.js";

/** Key + revision live in the shared registry (`platform/storage/keys.ts`). */
const { key: KEY, rev: REVISION } = HASHTAG_FOLLOW;
/** Serialises changes from tabs and the background (an identifier, not a tunable). */
const LOCK = "fedi-news:hashtags";

/**
 * The record of what the app follows for the user, in PROFILE: losing it would
 * leave tags followed that nobody looks after. Account-bound, never exported.
 * Changes are small functions applied under a cross-tab lock, so an Undo clicked
 * in a tab and an evaluation in the background can't overwrite each other.
 */
export class HashtagStore {
  constructor(
    private readonly storage: StorageFacade,
    private readonly locks: LockRunner,
  ) {}

  load(): Promise<HashtagState> {
    return readHashtagState(this.storage);
  }

  /** Apply `change` to the stored state; returns what was stored. */
  async update(change: (state: HashtagState) => void): Promise<HashtagState> {
    const done = await this.locks.run(LOCK, async () => {
      const state = await this.load();
      change(state);
      await this.storage.set("PROFILE", KEY, state, REVISION);
      return state;
    });
    // Without `ifAvailable` the lock is always acquired.
    return done.acquired ? done.value : this.load();
  }
}

/** The stored state (or the initial one), for users that change nothing. */
export async function readHashtagState(storage: StorageFacade): Promise<HashtagState> {
  return (await storage.get<HashtagState>("PROFILE", KEY, REVISION)) ?? structuredClone(INITIAL_HASHTAG_STATE);
}
