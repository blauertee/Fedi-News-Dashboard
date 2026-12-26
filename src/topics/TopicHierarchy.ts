import type { CooccurrenceStore } from "./CooccurrenceStore.js";
import type { TopicStore } from "./TopicStore.js";
import type { TopicId, TopicNode, TopicTree } from "../domain/taxonomy.js";
import type { TopicsConfig } from "../config/topicsConfig.js";
import { SEED_TOPIC_ROOTS } from "../domain/taxonomy.js";
import { getConfig } from "../config/Config.js";
import { createLogger } from "../util/log.js";
import { openTopicLinker, type TopicLinker } from "./TopicLinker.js";
import { bestSpelling, vocabulary, type CoData } from "./tagStatistics.js";
import { saveTopicNames, topicLabel, type TopicNames } from "./topicNames.js";

const log = createLogger("topics");

/**
 * Keeps the topic tree: which topics there are right now, and what each belongs
 * to (docs/TOPICS.md §3.4).
 *
 * **Which topics** is decided by the counts (`tagStatistics.vocabulary`): seen
 * on enough stories, and either known to the dictionary or used by more than one
 * outlet's whim.
 *
 * **What belongs where** is decided by knowledge, never by counts: a topic's
 * parent is the broader topic the dictionary (or Wikipedia) names for it —
 * Friedrich Merz under politics, Köln in Nordrhein-Westfalen. Broader topics
 * that aren't in use themselves are skipped, so the tree stays shallow. A topic
 * nobody knows anything about has no parent; a missing one costs nothing, while
 * a wrong one would hide stories when its parent is hidden.
 *
 * The roots in `SEED_TOPIC_ROOTS` are always there. The tree is rebuilt as a
 * batch, after a run, from the counts alone — the same counts give the same
 * tree. What the user set (affinity, lock) is carried over, also to a topic's
 * new id when the dictionary has learned what it is (`TopicLinker.relink`).
 */
export class TopicHierarchy {
  constructor(
    private readonly topics: TopicStore,
    private readonly cooccurrence: CooccurrenceStore,
    private readonly knobs: TopicsConfig,
    private readonly openLinker: () => Promise<TopicLinker> = () => openTopicLinker(topics.storage),
  ) {}

  /** What is known about topics right now (the scorer asks it about topics outside the tree). */
  linker(): Promise<TopicLinker> {
    return this.openLinker();
  }

  /** Rebuild the tree from the current counts and persist it. */
  async recompute(): Promise<TopicTree> {
    const linker = await this.openLinker();
    // Stories counted before a tag was understood join its topic now.
    await this.cooccurrence.regroup((id) => {
      const to = linker.relink(id);
      return linker.entity(to) ? to : id;
    });
    const data = await this.cooccurrence.snapshot();
    const vocab = vocabulary(data, (id) => linker.entity(id) !== undefined, this.knobs);

    // Built around the affinities stored *now*, in one serialized
    // read-modify-write, so an interest set while this ran isn't overwritten.
    const tree = await this.topics.rebuild((existing) => assemble(existing, data, vocab, linker));
    await saveTopicNames(this.topics.storage, namesOf(tree, data, linker));
    log.info("topics rebuilt", {
      known: vocab.filter((id) => linker.entity(id)).length,
      vocab: vocab.length,
      nodes: Object.keys(tree).length,
    });
    return tree;
  }

  /** Load the last derived tree from PROFILE. */
  async current(): Promise<TopicTree> {
    return this.topics.getTree();
  }

  /** The ancestor chain (most specific first) up to a root. */
  ancestorsOf(tree: TopicTree, id: TopicId): TopicNode[] {
    const chain: TopicNode[] = [];
    const seen = new Set<TopicId>([id]);
    let parent = tree[id]?.parents[0];
    while (parent && !seen.has(parent) && tree[parent]) {
      seen.add(parent);
      chain.push(tree[parent]!);
      parent = tree[parent]!.parents[0];
    }
    return chain;
  }
}

function assemble(existing: TopicTree, data: CoData, vocab: readonly TopicId[], linker: TopicLinker): TopicTree {
  const neutral = getConfig().ui.interests.neutral;
  const tree: TopicTree = {};
  const add = (id: TopicId): TopicNode =>
    (tree[id] ??= {
      id,
      label: topicLabel(id),
      parents: [],
      children: [],
      df: Math.round(data.df[id] ?? 0),
      interest: neutral,
      locked: false,
    });
  for (const id of [...SEED_TOPIC_ROOTS, ...vocab]) add(id);

  // What the user made of a topic outlives its being in the news, and moves with
  // it to a new id. (Only what was learned about a rubric goes: no story carries
  // it any more.) Sorted: which of several merged topics came first must not
  // decide what becomes of them.
  const set = Object.values(existing).filter((n) => n.locked || (n.interest !== neutral && linker.isTopic(n.id)));
  const merged = new Map<TopicId, Pick<TopicNode, "interest" | "locked">>();
  for (const node of set.sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const id = tree[node.id] ? node.id : linker.relink(node.id);
    const before = merged.get(id);
    merged.set(id, before ? stronger(before, node) : node);
  }
  for (const [id, { interest, locked }] of merged) Object.assign(add(id), { interest, locked });

  for (const node of Object.values(tree)) {
    const seen = new Set<TopicId>([node.id]);
    let up = linker.entity(node.id)?.parent ?? null;
    while (up && !tree[up] && !seen.has(up)) {
      seen.add(up);
      up = linker.entity(up)?.parent ?? null;
    }
    if (!up || !tree[up] || up === node.id) continue;
    node.parents = [up];
    tree[up]!.children.push(node.id);
  }
  return tree;
}

/**
 * Two topics turned out to be one: what the user pinned beats what was
 * learned, then the stronger feeling counts, and of two equally strong ones the
 * dislike — showing something that was hidden is the worse mistake.
 */
function stronger<T extends Pick<TopicNode, "interest" | "locked">>(a: T, b: T): T {
  if (a.locked !== b.locked) return a.locked ? a : b;
  const by = Math.abs(a.interest) - Math.abs(b.interest);
  return by !== 0 ? (by > 0 ? a : b) : a.interest <= b.interest ? a : b;
}

function namesOf(tree: TopicTree, data: CoData, linker: TopicLinker): TopicNames {
  const names: TopicNames = {};
  for (const id of Object.keys(tree).sort()) {
    const known = linker.entity(id)?.names;
    const any = known ? undefined : bestSpelling(data.spelled[id]);
    if (known) names[id] = { ...known };
    else if (any) names[id] = { any: any.charAt(0).toUpperCase() + any.slice(1) };
  }
  return names;
}
