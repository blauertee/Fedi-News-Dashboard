import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import { SEED_TOPIC_ROOTS, type TopicId } from "../domain/taxonomy.js";
import { TtlMap } from "../discovery/TtlCache.js";
import { getConfig } from "../config/Config.js";
import { createLogger } from "../util/log.js";
import { EntityIndex, loadEntityIndex, type TopicEntity } from "./EntityIndex.js";
import { isTelling, isUnder, spotTopics, type SpottedTopic, type StoryText } from "./TopicSpotter.js";
import { TopicSplitStore, type TopicSplits } from "./TopicSplitStore.js";
import { foldKey, isJunk, namesOutlet, tagText, unwrap } from "./tagText.js";

const log = createLogger("topic-linker");

/** CACHE: what Wikipedia said about a tag (`WikipediaLookup`), by the tag's key; null = nothing certain. */
const LEARNED = { key: "topicLinks", rev: 1 } as const;

/** The context a tag was found in. */
export interface TagContext {
  /** Two-letter language of the page; null or absent = unknown. */
  language?: string | null;
  /** Domain of the outlet that tagged it. */
  outlet?: string;
}

/** A tag, understood. */
export interface TopicLink {
  id: TopicId;
  /** The tag as text, without the publisher's wrapping. */
  spelling: string;
  /** What it is, when the dictionary or Wikipedia knows. */
  entity?: TopicEntity;
}

/**
 * Turns raw tags into topics (docs/TOPICS.md §3). Pure and synchronous once
 * built: the same tag in the same language is always the same topic, whatever
 * came before it.
 *
 *  1. Codes, dates, rubric names and the outlet's own name are no topics.
 *  2. The shipped dictionary, then what was learned from Wikipedia: "KI", "AI",
 *     "#kunstlicheintelligenz" and "Schwerpunkt Künstliche Intelligenz" become
 *     the one topic `Künstliche Intelligenz`.
 *  3. Everything else stands for itself: its letters are its id.
 *
 * A known topic's id is its article's title in the German Wikipedia (or the
 * English one) — readable, unique, and the same from whichever language it was
 * reached. The root topics keep their short ids (`politics`).
 */
export class TopicLinker {
  private readonly learnedById = new Map<TopicId, TopicEntity>();

  constructor(
    readonly dictionary: EntityIndex,
    private readonly learned: ReadonlyMap<string, TopicEntity> = new Map(),
    private readonly splits: TopicSplits = {},
  ) {
    for (const e of learned.values()) this.learnedById.set(e.id, dictionary.get(e.id) ?? e);
  }

  /** The topic a tag stands for, or null when it is none. */
  link(raw: string, { language = null, outlet }: TagContext = {}): TopicLink | null {
    const text = tagText(raw);
    if (isJunk(text)) return null;
    const spelling = unwrap(text);
    const key = foldKey(spelling);
    const own = foldKey(text);
    if (outlet && (namesOutlet(own, outlet) || namesOutlet(key, outlet))) return null;
    const entity = this.dictionary.find(text, language) ?? this.learned.get(key);
    if (entity && !this.isSplit(key, entity.id) && !this.isSplit(own, entity.id)) return { id: entity.id, spelling, entity };
    return { id: key, spelling };
  }

  /** The topics of a story: linked, without junk and repeats, order kept. */
  linkAll(raws: readonly string[], context: TagContext = {}): TopicLink[] {
    const out = new Map<TopicId, TopicLink>();
    for (const raw of raws) {
      const link = this.link(raw, context);
      if (link && !out.has(link.id)) out.set(link.id, link);
    }
    return [...out.values()];
  }

  /**
   * The topics a story's own words name (`TopicSpotter`), by the same rules as its
   * tags: not the outlet itself, and no spelling the user took out of a topic.
   */
  inText(text: StoryText, { outlet }: TagContext = {}): SpottedTopic[] {
    return spotTopics(this.dictionary, text).filter(({ id, spelling }) => {
      const key = foldKey(spelling);
      return !(outlet && namesOutlet(key, outlet)) && !this.isSplit(key, id);
    });
  }

  /** Whether the topic says what a story is about: a known one, neither a root nor a word like "Mensch". */
  isTelling(id: TopicId): boolean {
    return isTelling(this.dictionary, id);
  }

  /** Whether it is one of those, and lies under one of the tree's roots. */
  isSubject(id: TopicId): boolean {
    return this.isTelling(id) && isUnder(this.dictionary, id, SEED_TOPIC_ROOTS);
  }

  /** The known topic with this Wikidata number. */
  byQid(qid: string): TopicEntity | undefined {
    return this.dictionary.byQid(qid);
  }

  /** Everything the dictionary knows. */
  entities(): Iterable<TopicEntity> {
    return this.dictionary.entities();
  }

  /** Whether the user took this spelling out of some topic: then it is meant to stand for itself. */
  isKeptApart(key: string): boolean {
    return Object.hasOwn(this.splits, key);
  }

  /** What is known about a topic; undefined for one that only stands for itself. */
  entity(id: TopicId): TopicEntity | undefined {
    return this.dictionary.get(id) ?? this.learnedById.get(id);
  }

  /**
   * Today's id for a topic stored earlier — before the dictionary knew it, or
   * under a name it has since changed. Any id is itself a spelling of its topic
   * (`künstlicheIntelligenz`), so this is the same question as for a new tag,
   * and what the user set for a topic follows it wherever it moves.
   */
  relink(id: TopicId): TopicId {
    return this.entity(id) ? id : (this.link(spaced(id))?.id ?? id);
  }

  /** Whether an id stored earlier would still be a topic today ("news" and "thursday" once were). */
  isTopic(id: TopicId): boolean {
    return this.entity(id) !== undefined || this.link(spaced(id)) !== null;
  }

  private isSplit(key: string, id: TopicId): boolean {
    return Object.hasOwn(this.splits, key) && this.splits[key]!.includes(id);
  }
}

/** `künstlicheIntelligenz` → `künstliche Intelligenz`: ids were written like that once. */
function spaced(id: TopicId): string {
  return id.replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, "$1 $2");
}

let dictionary: Promise<EntityIndex> | null = null;

/** The shipped dictionary, read once per page; an empty one (every tag for itself) if it can't be read. */
function sharedDictionary(): Promise<EntityIndex> {
  const { url, sliceMs } = getConfig().topics.dictionary;
  dictionary ??= loadEntityIndex(url, sliceMs).catch((err) => {
    log.warn("no topic dictionary; tags stand for themselves", { err: String(err) });
    dictionary = null; // try again next time
    return EntityIndex.parse("");
  });
  return dictionary;
}

/** What was learned from Wikipedia, kept in CACHE with an age limit. */
export class LearnedLinks {
  private readonly map: TtlMap<TopicEntity>;

  constructor(storage: StorageFacade, now: () => number = Date.now) {
    this.map = new TtlMap<TopicEntity>(storage, LEARNED.key, LEARNED.rev, now);
  }

  /** `undefined` = never asked (or long ago), null = Wikipedia has nothing certain. */
  get(key: string): Promise<TopicEntity | null | undefined> {
    const { ttlMs, negativeTtlMs } = getConfig().topics.lookup;
    return this.map.get(key, ttlMs, negativeTtlMs);
  }

  async all(): Promise<Map<string, TopicEntity>> {
    const out = new Map<string, TopicEntity>();
    for (const key of await this.map.keys()) {
      const entity = await this.get(key);
      if (entity) out.set(key, entity);
    }
    return out;
  }

  async add(entries: Iterable<[string, TopicEntity | null]>): Promise<void> {
    for (const [key, entity] of entries) await this.map.set(key, entity);
    await this.map.flush(getConfig().topics.lookup.maxEntries);
  }
}

/** A linker with everything known right now. Reads the packaged dictionary and storage, never the network. */
export async function openTopicLinker(storage: StorageFacade, now: () => number = Date.now): Promise<TopicLinker> {
  const [index, learned, splits] = await Promise.all([
    sharedDictionary(),
    new LearnedLinks(storage, now).all(),
    new TopicSplitStore(storage).all(),
  ]);
  return new TopicLinker(index, learned, splits);
}
