import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import type { TopicId } from "../domain/taxonomy.js";
import { EntityIndex } from "./EntityIndex.js";
import { openTopicLinker, TopicLinker, type TagContext, type TopicLink } from "./TopicLinker.js";
import type { SpottedTopic, StoryText } from "./TopicSpotter.js";

export { topicLabel } from "./topicNames.js";

/**
 * Turns the raw tags of a story (hashtags, Open Graph, JSON-LD, IPTC keywords)
 * into topics, through the `TopicLinker`. `prepare()` reads the dictionary and
 * what was learned; before that — or without a storage — every tag stands for
 * itself, folded to its letters. No model and no request is involved.
 */
export class TagNormalizer {
  private linker = new TopicLinker(EntityIndex.parse(""));

  constructor(private readonly storage?: StorageFacade) {}

  async prepare(): Promise<TopicLinker> {
    if (this.storage) this.linker = await openTopicLinker(this.storage);
    return this.linker;
  }

  get dictionary(): EntityIndex {
    return this.linker.dictionary;
  }

  /** The topics of a tag set with their spellings; no repeats, order kept. */
  links(rawTags: readonly string[], context?: TagContext): TopicLink[] {
    return this.linker.linkAll(rawTags, context);
  }

  /** The topics the story's own words name (`TopicSpotter`). */
  inText(text: StoryText, context?: TagContext): SpottedTopic[] {
    return this.linker.inText(text, context);
  }

  /** Whether the topic says what a story is about ("Politik" doesn't). */
  isTelling(id: TopicId): boolean {
    return this.linker.isTelling(id);
  }

  /** Whether it does, and belongs to a subject of the tree: "Leipzig" alone doesn't say what happened there. */
  isSubject(id: TopicId): boolean {
    return this.linker.isSubject(id);
  }

  /** One raw tag's topic (`""` if it is none). */
  normalize(rawTag: string, context?: TagContext): TopicId {
    return this.linker.link(rawTag, context)?.id ?? "";
  }

  /** A tag set's topics, without empties and duplicates (order preserved). */
  normalizeAll(rawTags: readonly string[], context?: TagContext): TopicId[] {
    return this.links(rawTags, context).map((l) => l.id);
  }
}
