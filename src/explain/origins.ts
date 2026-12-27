import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import { rubricOf, type NewsItem, type RubricId, type SectionId } from "../domain/models.js";
import type { SectionSource } from "../pipeline/stages/SectionClassifier.js";
import { sectionOf } from "../pipeline/stages/StoryClassifier.js";
import { languageOfStory } from "../pipeline/storyLanguage.js";
import { SourceBook } from "../sources/SourceBook.js";
import { openTopicLinker } from "../topics/TopicLinker.js";

/**
 * Where a story's topics, section and language come from. The pipeline doesn't keep that, and it
 * isn't noted either; but the same functions can be asked again about what *is* kept — tags,
 * headline, teaser, address. What those don't yield came from the article's page, which isn't kept.
 */
export interface StoryOrigins {
  /** By topic: the tag (of the post or the page) or the words that name it. A topic missing here was named by neither. */
  topics: Map<string, { from: "tag" | "title" | "teaser"; spelling: string }>;
  /** What names the section without the page — `outlet`: nearly all other stories of the outlet are in it —; null: only the page does, or there is none. */
  section: SectionSource | "outlet" | null;
  /** Headline, teaser and address by themselves come to the same language. */
  languageByWords: boolean;
}

/** One country's affairs are national for some and the world for others. */
const isSame = (filed: SectionId | RubricId, placed: SectionId | undefined): boolean => filed === placed || [filed, placed].every((s) => s === "national" || s === "world");

export type OriginatedItem = Pick<NewsItem, "canonicalUrl" | "title" | "description" | "tags" | "topics" | "outletDomain" | "sharers" | "section" | "lang">;

/** Reads the packaged dictionary and storage, never the network. */
export async function originsOf(storage: StorageFacade, item: OriginatedItem): Promise<StoryOrigins> {
  const linker = await openTopicLinker(storage);
  const { canonicalUrl: url, title, description, tags, outletDomain: outlet, lang = null } = item;
  const topics: StoryOrigins["topics"] = new Map();
  // The page's language was known for some tags and not for others.
  for (const language of [lang, null]) {
    for (const { id, spelling } of linker.linkAll(tags, { outlet, language })) if (!topics.has(id)) topics.set(id, { from: "tag", spelling });
  }
  for (const { id, spelling, where } of linker.inText({ title, teaser: description, language: lang }, { outlet })) {
    if (!topics.has(id)) topics.set(id, { from: where, spelling });
  }
  // A story kept from before a topic was understood still names it the old way.
  for (const id of item.topics) {
    const known = topics.get(linker.relink(id));
    if (known && !topics.has(id)) topics.set(id, known);
  }
  const section = sectionOf(item, { url, page: null }, linker.dictionary);
  const usual = (await SourceBook.open(storage)).usualSection(outlet);
  return {
    topics,
    section: section?.section && isSame(section.section, item.section) ? section.source : usual && item.section && isSame(usual, rubricOf(item.section)) ? "outlet" : null,
    languageByWords: lang !== null && languageOfStory({ title, description, url }).lang === lang,
  };
}
