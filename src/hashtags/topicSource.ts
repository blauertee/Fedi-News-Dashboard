import type { NewsItem } from "../domain/models.js";
import type { TopicId, TopicTree } from "../domain/taxonomy.js";
import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import type { CoData } from "../topics/CooccurrenceStore.js";
import type { ShownStory } from "./evidence.js";
import { SEED_TOPIC_ROOTS } from "../domain/taxonomy.js";
import { CooccurrenceStore } from "../topics/CooccurrenceStore.js";
import { openTopicLinker, type TopicLinker } from "../topics/TopicLinker.js";
import { TopicStore } from "../topics/TopicStore.js";
import { isHashtag, tagKey, type PoolTopic } from "./specificity.js";
import type { HashtagState } from "./state.js";
import { getConfig } from "../config/Config.js";
import { atOnce, breath, inSlices, type Steps } from "../util/breath.js";

/**
 * **The only place where followed hashtags touch the topic layer.** Topics are
 * concepts with one id, however they are written (docs/TOPICS.md §3.6); a server
 * knows only hashtags. Everything else in `hashtags/` works with *tag keys* (a
 * hashtag's name, folded) and never sees a topic id; here each topic gets the
 * hashtag that stands for it.
 *
 * Which one: the one the user's own sources write most often after a `#`. Never
 * one made up from the topic's name — "#KünstlicheIntelligenz" may be what a
 * dictionary says and "#KI" what people write, and a compound of two words may not
 * exist as a hashtag at all. A topic nobody tags is no candidate; it still counts
 * among the topics tested.
 *
 * Taken from the topic layer: the topics of a story (`NewsItem.topics`), the counts
 * (`CooccurrenceStore.snapshot`), today's id of a topic (`TopicLinker.relink`),
 * parents, affinity and lock (`TopicStore.getTree`), and the fixed roots.
 */

/** What the exposure log keeps of a story's topics: their ids at the time. */
export function topicsOf(item: Pick<NewsItem, "topics">): TopicId[] {
  return [...new Set(item.topics)];
}

/** What the decisions need to know about a topic, by tag key. */
export interface TopicFacts {
  /** Turned down by the user: the topic itself or anything above it. */
  disliked: boolean;
  /** Set to the highest level by hand. */
  explicit: boolean;
  /** Tag keys of everything above it in the tree. */
  above: ReadonlySet<string>;
}
export type TopicView = ReadonlyMap<string, TopicFacts>;

/** Everything taken from the topic layer for one evaluation. */
export interface TopicsNow {
  topics: TopicView;
  counts: { n: number; topics: ReadonlyMap<string, PoolTopic>; spellings: ReadonlyMap<string, string> };
  roots: ReadonlySet<string>;
  /** The key of a topic stored earlier, under whatever id. */
  keyOf(id: TopicId): string;
}

/** Tags that have a history with this user keep standing for their topic, whatever is written more today. */
type Known = Pick<HashtagState, "tags" | "never" | "manual" | "cooldown" | "topics">;

/**
 * Work out which hashtag stands for which topic, and what is known about each. Pure.
 * `dictionary`: the names of the concepts known anyway, for telling an umbrella term
 * (Klimaschutz, Klimapolitik, … under Klima) before the pool has shown it.
 */
export function topicsNow(...of: Parameters<typeof workingOut>): TopicsNow {
  return atOnce(workingOut(...of));
}

/** The same, topic by topic: thousands of them take a slow computer a while. */
function* workingOut(
  tree: TopicTree,
  data: Pick<CoData, "n" | "df" | "by" | "spelled" | "hashtags">,
  relink: (id: TopicId) => TopicId,
  known: Known,
  dictionary: Iterable<{ id: TopicId; name: string }> = [],
): Steps<TopicsNow> {
  // Counts and tree by today's ids: two ids of what is one topic now are added up.
  const today = new Map<TopicId, TopicId>();
  const idNow = (id: TopicId): TopicId => today.get(id) ?? today.set(id, relink(id)).get(id)!;
  const gathered = new Map<TopicId, Gathered>();
  const at = (id: TopicId): Gathered => {
    const now = idNow(id);
    return gathered.get(now) ?? gathered.set(now, { df: 0, by: {}, spelled: {}, hashtags: {} }).get(now)!;
  };
  for (const [id, c] of Object.entries(data.df)) {
    at(id).df += c;
    yield;
  }
  for (const part of ["by", "spelled", "hashtags"] as const) {
    for (const [id, counts] of Object.entries(data[part])) {
      const into = at(id)[part];
      for (const [k, c] of Object.entries(counts)) into[k] = (Object.hasOwn(into, k) ? into[k]! : 0) + c;
      yield;
    }
  }
  for (const id of [...Object.keys(tree), ...SEED_TOPIC_ROOTS]) at(id);

  const rank = ranking(known);
  const keys = new Map<TopicId, string>();
  const topics = new Map<string, PoolTopic>();
  const spellings = new Map<string, string>();
  for (const [id, g] of [...gathered].sort((a, b) => b[1].df - a[1].df || (a[0] < b[0] ? -1 : 1))) {
    yield;
    const own = Object.entries(known.topics).filter(([tag, of]) => rank.has(tag) && idNow(of) === id).map(([tag]) => tag);
    const hashtag = hashtagFor(g.hashtags, own, rank);
    const key = hashtag === null ? tagKey(id) : tagKey(hashtag);
    keys.set(id, key);
    if (!key) continue;
    for (const s of [id, ...Object.keys(g.spelled), ...Object.keys(g.hashtags)]) {
      const folded = tagKey(s);
      if (folded && !spellings.has(folded)) spellings.set(folded, key);
    }
    const uses = Object.values(g.by);
    const before = topics.get(key);
    // Two topics under one hashtag are one thing to a server; the more used one was first.
    topics.set(key, {
      id: before?.id ?? id,
      df: (before?.df ?? 0) + g.df,
      outlets: Math.max(before?.outlets ?? 0, uses.length),
      topShare: before?.topShare ?? (uses.length === 0 ? 1 : Math.max(...uses) / uses.reduce((a, b) => a + b, 0)),
      hashtag: before?.hashtag ?? hashtag,
      names: [...new Set([...(before?.names ?? []), key, tagKey(id)])].filter(Boolean),
    });
  }
  const keyOf = (id: TopicId): string => keys.get(idNow(id)) ?? tagKey(id);
  for (const { id, name } of dictionary) {
    const folded = tagKey(name);
    if (!spellings.has(folded)) spellings.set(folded, keys.get(id) ?? tagKey(id));
    yield;
  }
  return {
    topics: topicView(tree, keyOf),
    counts: { n: data.n, topics, spellings },
    roots: new Set(SEED_TOPIC_ROOTS.flatMap((id) => [tagKey(id), keyOf(id)])),
    keyOf,
  };
}

interface Gathered {
  df: number;
  by: Record<string, number>;
  spelled: Record<string, number>;
  hashtags: Record<string, number>;
}

/** How strongly each tag with a history claims its topic: followed, refused for good, the user's own, resting. */
function ranking({ tags, never, manual, cooldown }: Known): Map<string, number> {
  const rank = new Map<string, number>();
  [tags.map((t) => t.tag), never, manual, Object.keys(cooldown)].forEach((list, i) => {
    for (const tag of list) if (!rank.has(tag)) rank.set(tag, i);
  });
  return rank;
}

/** The hashtag of one topic: one with a history, else the one written most. Null if there is none. */
function hashtagFor(written: Record<string, number>, own: readonly string[], rank: ReadonlyMap<string, number>): string | null {
  const seen = Object.entries(written)
    .filter(([name]) => isHashtag(name))
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .map(([name]) => name);
  const claimed = [...new Set([...seen.filter((name) => rank.has(tagKey(name))), ...own])];
  claimed.sort((a, b) => rank.get(tagKey(a))! - rank.get(tagKey(b))!);
  return claimed[0] ?? seen[0] ?? null;
}

/** The tree by tag key. Topics that share a hashtag are one: a dislike of any of them counts. */
function topicView(tree: TopicTree, keyOf: (id: TopicId) => string): TopicView {
  const { explicitAffinity } = getConfig().hashtagFollow.evidence;
  const view = new Map<string, TopicFacts>();
  for (const [id, node] of Object.entries(tree)) {
    const key = keyOf(id);
    if (!key) continue;
    const chain = lineage(tree, id);
    const known = view.get(key);
    view.set(key, {
      disliked: known?.disliked || chain.some((t) => tree[t]!.interest < 0),
      explicit: known?.explicit || (node.locked && node.interest >= explicitAffinity),
      above: new Set([...(known?.above ?? []), ...chain.slice(1).map(keyOf)].filter((k) => k !== key)),
    });
  }
  return view;
}

/** The logged stories with the hashtags their topics stand for now. */
export function byTag(log: readonly (Omit<ShownStory, "tags"> & { topics: TopicId[] })[], keyOf: TopicsNow["keyOf"]): ShownStory[] {
  return log.map(({ topics, ...story }) => ({ ...story, tags: [...new Set(topics.map(keyOf).filter(Boolean))] }));
}

/** Read it all from storage and the packaged dictionary, never from the network — in a few shorter steps. */
export async function loadTopics(storage: StorageFacade, known: Known, now: () => number): Promise<TopicsNow> {
  const data = await new CooccurrenceStore(storage, now).snapshot(); // a copy of our own
  const tree = await new TopicStore(storage).getTree();
  const linker = await openTopicLinker(storage, now);
  await breath();
  const steps = workingOut(tree, data, (id) => linker.relink(id), known, conceptNames(linker));
  return inSlices(steps, getConfig().hashtagFollow.evaluation.sliceMs);
}

/** The dictionary's concepts by their German names, as compounds are a German matter; people's names build on nothing. */
export function* conceptNames(linker: Pick<TopicLinker, "entities">): Iterable<{ id: TopicId; name: string }> {
  for (const { id, kind, names } of linker.entities()) if (kind !== "person") yield { id, name: names["de"] ?? id };
}

/** The topic and everything above it, nearest first. */
function lineage(tree: TopicTree, id: TopicId): TopicId[] {
  const out: TopicId[] = [];
  for (let at: TopicId | undefined = id; at && !out.includes(at) && tree[at]; at = tree[at]!.parents[0]) out.push(at);
  return out;
}
