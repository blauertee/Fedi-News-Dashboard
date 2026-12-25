import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import type { TopicId, TopicNode, TopicTree } from "../domain/taxonomy.js";
import { getConfig } from "../config/Config.js";
import { topicLabel } from "./TagNormalizer.js";

const TREE_KEY = "topics:tree";
/** Bump when the TopicTree/TopicNode shape changes (see AGENTS.md). Rev 3:
 *  `interest` is now a signed −1..1 affinity (neutral 0), replacing the 0..1
 *  scale — stale data resets to neutral rather than mis-reading as disliked. */
const TREE_REVISION = 3;

/**
 * The persistent backend for the topic tree and each topic's affinity + lock
 * state. Lives in the portable PROFILE tier (export/import, syncs across
 * devices). The tree *structure* (parents/children) is filled in by
 * `TopicHierarchy.recompute`; this store owns persistence and the per-node
 * `df` snapshot, `interest` (−1..1 affinity, 0 neutral), and `locked` flag.
 *
 * Writes are serialized so concurrent `observe`/`setInterest`/`setLocked` calls
 * (enrichment runs in parallel) don't clobber each other through read-modify-
 * write races.
 */
export class TopicStore {
  private chain: Promise<void> = Promise.resolve();

  constructor(private readonly storage: StorageFacade) {}

  /** The whole tree (empty record if nothing stored yet). */
  async getTree(): Promise<TopicTree> {
    return (await this.storage.get<TopicTree>("PROFILE", TREE_KEY, TREE_REVISION)) ?? {};
  }

  /** Replace the tree wholesale. */
  async setTree(tree: TopicTree): Promise<void> {
    await this.storage.set("PROFILE", TREE_KEY, tree, TREE_REVISION);
  }

  /**
   * Replace the tree with `build(current)` (used by the hierarchy recompute),
   * serialized with the other writes: an affinity or lock the user sets around
   * the same time is either in `current` or applied to the result, never lost.
   */
  async rebuild(build: (current: TopicTree) => TopicTree): Promise<TopicTree> {
    return this.serialize(async () => {
      const tree = build(await this.getTree());
      await this.setTree(tree);
      return tree;
    });
  }

  /** Ensure each topic exists as a node and bump its df snapshot. */
  async observe(topics: TopicId[]): Promise<void> {
    await this.observeMany([topics]);
  }

  /**
   * `observe` for many items in one read-modify-write of the tree (the
   * pipeline batches a whole run's items instead of rewriting the PROFILE tree
   * once per item).
   */
  async observeMany(items: TopicId[][]): Promise<void> {
    const sets = items.map((topics) => [...new Set(topics)].filter(Boolean)).filter((u) => u.length > 0);
    if (sets.length === 0) return;
    await this.serialize(async () => {
      const tree = await this.getTree();
      for (const uniq of sets) {
        for (const id of uniq) {
          const node = tree[id] ?? newNode(id);
          node.df += 1;
          tree[id] = node;
        }
      }
      await this.setTree(tree);
    });
  }

  /** A topic's affinity (−1..1), or the neutral default if unseen. */
  async getInterest(id: TopicId): Promise<number> {
    return (await this.getTree())[id]?.interest ?? neutral();
  }

  /** Set a topic's affinity (clamped to −1..1), creating the node if needed. */
  async setInterest(id: TopicId, value: number): Promise<void> {
    if (!id) return;
    await this.serialize(async () => {
      const tree = await this.getTree();
      const node = tree[id] ?? newNode(id);
      node.interest = clampAffinity(value);
      tree[id] = node;
      await this.setTree(tree);
    });
  }

  /**
   * Apply an affinity update to many topics in a single read-modify-write (used
   * by the learner, whose one interaction touches every topic on an item).
   * `step(current, id)` returns the new affinity; locked topics are skipped and
   * the result is clamped to −1..1. Missing nodes are created so a just-observed
   * topic can still learn.
   */
  async updateInterests(
    ids: TopicId[],
    step: (current: number, id: TopicId) => number,
  ): Promise<void> {
    const uniq = [...new Set(ids)].filter(Boolean);
    if (uniq.length === 0) return;
    await this.serialize(async () => {
      const tree = await this.getTree();
      let changed = false;
      for (const id of uniq) {
        const node = tree[id] ?? newNode(id);
        if (node.locked) continue; // user pinned this topic
        const next = clampAffinity(step(node.interest, id));
        if (next === node.interest && tree[id]) continue;
        node.interest = next;
        tree[id] = node;
        changed = true;
      }
      if (changed) await this.setTree(tree);
    });
  }

  /** Whether automatic learning is frozen for this topic. */
  async isLocked(id: TopicId): Promise<boolean> {
    return (await this.getTree())[id]?.locked ?? false;
  }

  /** Pin/unpin a topic so learning leaves its affinity untouched. */
  async setLocked(id: TopicId, locked: boolean): Promise<void> {
    if (!id) return;
    await this.serialize(async () => {
      const tree = await this.getTree();
      const node = tree[id] ?? newNode(id);
      node.locked = locked;
      tree[id] = node;
      await this.setTree(tree);
    });
  }

  /** All affinities as a flat map, for the scorer. */
  async interests(): Promise<Record<TopicId, number>> {
    const tree = await this.getTree();
    const out: Record<TopicId, number> = {};
    for (const [id, node] of Object.entries(tree)) out[id] = node.interest;
    return out;
  }

  private serialize<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
}

/** The neutral affinity from config (0 by default). */
function neutral(): number {
  return getConfig().ui.interests.neutral;
}

/** Keep an affinity inside the signed [−1,1] range. */
function clampAffinity(value: number): number {
  return Math.min(1, Math.max(-1, value));
}

function newNode(id: TopicId): TopicNode {
  return {
    id,
    label: topicLabel(id),
    parents: [],
    children: [],
    df: 0,
    interest: neutral(),
    locked: false,
  };
}
