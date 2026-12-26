import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import type { StorySnapshot } from "../ui/editionPage.js";
import { SAVED_STORIES } from "../platform/storage/keys.js";
import { getConfig } from "../config/Config.js";
import { httpUrl } from "../util/url.js";
import { createLogger } from "../util/log.js";

const log = createLogger("saved");
const { key: KEY, rev: REVISION } = SAVED_STORIES;

/** A story kept for later: only what its line in the list needs. */
export interface SavedStory {
  url: string;
  title: string;
  outlet: string;
  /** ISO time of the post. */
  publishedAt: string;
  /** When it was saved (epoch ms). */
  savedAt: number;
}

/**
 * "Saved": the stories the user kept, newest first. PROFILE tier, in the
 * settings file — somebody who saved an article expects to find it, also on a
 * new computer — and capped (`ui.story.savedMax`; the oldest go first).
 */
export class SavedStore {
  private chain: Promise<void> = Promise.resolve();

  constructor(private readonly storage: StorageFacade) {}

  async list(): Promise<SavedStory[]> {
    const stored = await this.storage.get<unknown>("PROFILE", KEY, REVISION);
    return isSavedList(stored) ? stored : [];
  }

  /** Keep a story. False: it isn't one that can be kept. */
  async add(story: Pick<StorySnapshot, "url" | "title" | "outlet" | "publishedAt">, now = Date.now()): Promise<boolean> {
    const { titleMaxChars } = getConfig().ui.edition.history;
    const { url, outlet, publishedAt } = story;
    const saved: SavedStory = { url, title: story.title.slice(0, titleMaxChars), outlet, publishedAt, savedAt: now };
    if (!isSavedStory(saved)) {
      log.warn("not a story that can be kept", { url });
      return false;
    }
    await this.change((list) => [saved, ...list.filter((s) => s.url !== url)]);
    return true;
  }

  /** Undo a `remove`: back in its old place. */
  async restore(story: SavedStory): Promise<void> {
    await this.change((list) => [story, ...list.filter((s) => s.url !== story.url)].sort((a, b) => b.savedAt - a.savedAt));
  }

  async remove(url: string): Promise<void> {
    await this.change((list) => list.filter((s) => s.url !== url));
  }

  private change(next: (list: SavedStory[]) => SavedStory[]): Promise<void> {
    const run = this.chain.then(async () => {
      const list = next(await this.list()).slice(0, getConfig().ui.story.savedMax);
      await this.storage.set("PROFILE", KEY, list, REVISION);
    });
    this.chain = run.catch(() => undefined);
    return run;
  }
}

/** Strict check of a stored or imported list. */
export function isSavedList(v: unknown): v is SavedStory[] {
  return Array.isArray(v) && v.length <= getConfig().ui.story.savedMax && v.every(isSavedStory);
}

function isSavedStory(v: unknown): v is SavedStory {
  if (typeof v !== "object" || v === null) return false;
  const { url, title, outlet, publishedAt, savedAt, ...rest } = v as Record<string, unknown>;
  const { titleMaxChars, urlMaxChars } = getConfig().ui.edition.history;
  return (
    Object.keys(rest).length === 0 &&
    typeof url === "string" && url.length <= urlMaxChars && httpUrl(url) !== null &&
    typeof title === "string" && title !== "" && title.length <= titleMaxChars &&
    typeof outlet === "string" && outlet.length <= titleMaxChars &&
    typeof publishedAt === "string" && !Number.isNaN(Date.parse(publishedAt)) &&
    typeof savedAt === "number" && Number.isFinite(savedAt)
  );
}
