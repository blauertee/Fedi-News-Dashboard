import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import type { NewsItem } from "../domain/models.js";
import { STORY_LANGUAGES } from "../platform/storage/keys.js";
import { createLogger } from "../util/log.js";

const { key: KEY, rev: REVISION } = STORY_LANGUAGES;
const log = createLogger("story-languages");

/**
 * The languages stories may be in (PROFILE), as lower-case primary subtags; null:
 * all of them, which is what holds until somebody chooses. Once chosen it is
 * strict: a story in another language, or in one that couldn't be determined,
 * is in no new edition (`EditionDesk`), counts as no news, and says nothing about the
 * user's sources (`HashtagController`).
 */
export class StoryLanguageStore {
  private allowed: ReadonlySet<string> | null = null;

  constructor(private readonly storage: StorageFacade) {}

  /** Read what is stored; `hides` goes by it from then on. */
  async load(): Promise<ReadonlySet<string> | null> {
    const stored = await this.storage.get<unknown>("PROFILE", KEY, REVISION);
    this.allowed = isLanguageList(stored) && stored.length > 0 ? new Set(stored) : null;
    return this.allowed;
  }

  /** `languages`: null or none for all. */
  async save(languages: readonly string[] | null): Promise<void> {
    const list = [...new Set(languages ?? [])];
    if (!isLanguageList(list)) throw new Error("not a list of languages");
    await this.storage.set("PROFILE", KEY, list, REVISION);
    this.allowed = list.length > 0 ? new Set(list) : null;
    log.info("story languages saved", { languages: list });
  }

  /** Whether the page must do without this story. */
  hides(item: Pick<NewsItem, "lang">): boolean {
    return isOtherLanguage(item, this.allowed);
  }
}

export function isOtherLanguage({ lang }: Pick<NewsItem, "lang">, allowed: ReadonlySet<string> | null): boolean {
  return allowed !== null && (lang === undefined || !allowed.has(lang));
}

/** A stored or imported value as a list of languages: subtags, each once. Empty means all. */
export function isLanguageList(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((l) => typeof l === "string" && /^[a-z]{2,3}$/.test(l)) && new Set(v).size === v.length;
}
