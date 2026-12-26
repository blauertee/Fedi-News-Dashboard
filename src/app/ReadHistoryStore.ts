import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import type { ReadStory } from "../pipeline/followUps.js";
import type { StorySnapshot } from "../ui/editionPage.js";
import { getConfig } from "../config/Config.js";

const KEY = "readHistory";
/** Bump when the shape of `ReadRecord` changes (see AGENTS.md). */
const REVISION = 1;

/** A story the user opened: enough to list it, and to recognise what comes after it. */
export interface ReadRecord extends ReadStory {
  outlet: string;
  /** When it was opened (epoch ms). */
  readAt: number;
}

/**
 * The stories the user opened, newest first. It outlives the pool, so a story
 * stays read after the pool dropped it, "Recently read" can list it, and new
 * developments can be told apart from news (`pipeline/followUps`). CACHE tier —
 * what somebody read belongs to this device and session — bounded by
 * `cache.readKeepMs` and `cache.readMax`.
 */
export class ReadHistoryStore {
  private chain: Promise<void> = Promise.resolve();

  constructor(private readonly storage: StorageFacade) {}

  async list(now = Date.now()): Promise<ReadRecord[]> {
    const all = (await this.storage.get<ReadRecord[]>("CACHE", KEY, REVISION)) ?? [];
    return all.filter((r) => now - r.readAt < getConfig().cache.readKeepMs);
  }

  /** Remember that `story` was opened. Opening it again moves it to the front. */
  async add(story: StorySnapshot, now = Date.now()): Promise<void> {
    const { titleMaxChars, teaserMaxChars } = getConfig().ui.edition.history;
    const record: ReadRecord = {
      url: story.url,
      title: story.title.slice(0, titleMaxChars),
      description: story.description.slice(0, teaserMaxChars),
      tags: story.tags,
      outlet: story.outlet,
      outletDomain: story.outletDomain,
      publishedAt: story.publishedAt,
      readAt: now,
    };
    const run = this.chain.then(async () => {
      const others = (await this.list(now)).filter((r) => r.url !== story.url);
      await this.storage.set("CACHE", KEY, [record, ...others].slice(0, getConfig().cache.readMax), REVISION);
    });
    this.chain = run.catch(() => undefined);
    await run;
  }
}
