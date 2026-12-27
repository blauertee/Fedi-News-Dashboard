import type { TopicId } from "../../domain/taxonomy.js";
import type { EntityIndex } from "../../topics/EntityIndex.js";
import type { TagNormalizer } from "../../topics/TagNormalizer.js";
import type { TagContext, TopicLink } from "../../topics/TopicLinker.js";
import type { StoryText } from "../../topics/TopicSpotter.js";
import type { CooccurrenceStore } from "../../topics/CooccurrenceStore.js";
import { isHouseStyle } from "../../topics/tagStatistics.js";
import { getConfig } from "../../config/Config.js";
import { debug } from "../../util/debug.js";
import { pathLabels } from "./SectionClassifier.js";

/** A story's words, and its address: a tag that only repeats the site's own folder says nothing. */
export interface TaggedText extends StoryText {
  url: string;
}

/**
 * Pipeline stage 5. Given an item's raw tags — the union of the post's hashtags
 * and the page's harvested metadata tags — it:
 *
 *   1. turns them into topics (`TagNormalizer` → `TopicLinker`): spellings and
 *      languages come together, codes and rubric names go,
 *   2. counts them (`CooccurrenceStore`), with the outlet that used them, and
 *   3. returns the item's topics, without the outlet's house style.
 *
 * If the tags name nothing a story could be recognised by — there are none, or only
 * "Politik" or the rubric it stands in — or no subject (a town, a paper), the topics its headline names join them
 * (`topics/TopicSpotter`, docs/TOPICS.md §10).
 *
 * Counting is **buffered**: nothing is written per item. `flush()` writes the
 * whole batch, and the pipeline calls it once per run, before the final rebuild
 * of the topics. `prepare()` reads what both steps need, once per run.
 *
 * No model and no fixed vocabulary — the topic set is open and learned. See
 * docs/TOPICS.md.
 */
export class TopicTagger {
  /** Whether a topic is one outlet's habit, by the counts at the start of the run. */
  private houseStyle: (id: TopicId) => boolean = () => false;

  constructor(
    private readonly normalizer: TagNormalizer,
    private readonly cooccurrence: CooccurrenceStore,
  ) {}

  /** Load the dictionary, the learned links and the counts. Without it, tags stand for themselves. */
  async prepare(): Promise<void> {
    const [linker, data] = await Promise.all([this.normalizer.prepare(), this.cooccurrence.snapshot()]);
    const knobs = getConfig().topics.statistics;
    // Settled now: the run goes on counting in the same data.
    const habits = new Set(Object.keys(data.df).filter((id) => isHouseStyle(data, id, (t) => linker.entity(t) !== undefined, knobs)));
    this.houseStyle = (id) => habits.has(id);
  }

  /** The shipped dictionary as `prepare` read it; empty before. */
  get dictionary(): EntityIndex {
    return this.normalizer.dictionary;
  }

  /** The topics of a tag set, for instant display (nothing is counted). */
  normalize(rawTags: string[], context?: TagContext, text?: TaggedText): TopicId[] {
    const links = this.normalizer.links(rawTags, context);
    return [...this.shown(links), ...this.read(links, context, text)];
  }

  /**
   * The topics of a story, counted (buffered) for the vocabulary and the scorer.
   * `hashtags`: those of `rawTags` that stood in the post.
   */
  async tag(rawTags: string[], context: TagContext = {}, hashtags: readonly string[] = [], text?: TaggedText): Promise<TopicId[]> {
    const links = this.normalizer.links(rawTags, context);
    const read = this.read(links, context, text);
    const tagged: Record<TopicId, string[]> = {};
    for (const name of new Set(hashtags.map((h) => h.toLowerCase()))) {
      const [link] = this.normalizer.links([name], context);
      if (link) (tagged[link.id] ??= []).push(name);
    }
    await this.cooccurrence.observe(
      links.map((l) => l.id),
      {
        ...(context.outlet ? { outlet: context.outlet, language: context.language ?? null } : {}),
        spelled: Object.fromEntries(links.map((l) => [l.id, l.spelling])),
        hashtags: tagged,
        read,
      },
    );
    return [...this.shown(links), ...read];
  }

  /** Persist everything counted since the last flush (one write). */
  async flush(): Promise<void> {
    await this.cooccurrence.flush();
  }

  /** The topics the story's words name beyond `links`, if those say too little. */
  private read(links: readonly TopicLink[], context: TagContext | undefined, text: TaggedText | undefined): TopicId[] {
    if (!text || !getConfig().topics.inText.enabled) return [];
    const has = new Set(links.map((l) => l.id));
    const rubrics = new Set(this.normalizer.links(pathLabels(text.url), context).map((l) => l.id));
    if ([...has].some((id) => !rubrics.has(id) && this.normalizer.isSubject(id))) return [];
    const spotted = this.normalizer.inText(text, context).filter((t) => !has.has(t.id));
    if (spotted.length > 0) debug.sample("spotted", { url: text.url, title: text.title, topics: spotted });
    return spotted.map((t) => t.id);
  }

  private shown(links: TopicLink[]): TopicId[] {
    return links.map((l) => l.id).filter((id) => !this.houseStyle(id));
  }
}
