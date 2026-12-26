import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import { SHARED_POSTS, type SharedPosts } from "../sources/gate.js";
import { SHARED_POSTS_CHOICE } from "../platform/storage/keys.js";
import { getConfig } from "../config/Config.js";

const { key: KEY, rev: REVISION } = SHARED_POSTS_CHOICE;

/**
 * What the page does with stories that only came through a boost (PROFILE): show those
 * from news sources (`pipeline.sources.sharedPosts`, unless somebody chose), none, or all.
 * Which stories that hides is worked out with every edition (`app/loadStoryGate`), so
 * nothing has to be fetched again when it changes.
 */
export class SharedPostsStore {
  constructor(private readonly storage: StorageFacade) {}

  async load(): Promise<SharedPosts> {
    const stored = await this.storage.get<unknown>("PROFILE", KEY, REVISION);
    return isSharedPosts(stored) ? stored : getConfig().pipeline.sources.sharedPosts;
  }

  save(choice: SharedPosts): Promise<void> {
    return this.storage.set("PROFILE", KEY, choice, REVISION);
  }
}

/** A stored or imported value as that choice. */
export function isSharedPosts(v: unknown): v is SharedPosts {
  return SHARED_POSTS.some((mode) => mode === v);
}
