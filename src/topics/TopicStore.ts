import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import type { TopicId, TopicNode, TopicTree } from "../domain/taxonomy.js";
import { getConfig } from "../config/Config.js";
import { loadTopicNames, topicLabel } from "./topicNames.js";
import { TOPIC_TREE } from "../platform/storage/keys.js";

/** Key + revision live in the shared registry (`platform/storage/keys.ts`);
 *  bump the revision there when the TopicTree/TopicNode shape changes. */
const { key: TREE_KEY, rev: TREE_REVISION } = TOPIC_TREE;

/** One topic's affinity before (null: the topic was new) and after a step. */
export interface InterestChange {
  id: TopicId;
  before: number | null;
  after: number;
  /** Only for `revertInterests`: the change was made under another id, which has become this one since. */
  renamed?: boolean;
}

/**
 * The persistent backend for the topic tree and each topic's affinity + lock
 * state. Lives in the portable PROFILE tier (export/import, syncs across
 * devices). The tree *structure* (parents/children) is filled in by
 * `TopicHierarchy.recompute`; this store owns persistence and the per-node
 * `df` snapshot, `interest` (−1..1 affinity, 0 neutral), and `locked` flag.
 *
 * Writes are serialized so concurrent `setInterest`/`setLocked`/`rebuild` calls
 * don't clobber each other through read-modify-write races.
 */
export class TopicStore {
  private chain: Promise<void> = Promise.resolve();
  private names: Promise<void> | null = null;

  constructor(readonly storage: StorageFacade) {}

  /** The whole tree (empty record if nothing stored yet), labelled in the interface language. */
  async getTree(): Promise<TopicTree> {
    await (this.names ??= loadTopicNames(this.storage));
    const tree = (await this.storage.get<TopicTree>("PROFILE", TREE_KEY, TREE_REVISION)) ?? {};
    for (const node of Object.values(tree)) node.label = topicLabel(node.id);
    return tree;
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
   * topic can still learn. Returns what changed, so it can be taken back.
   */
  async updateInterests(
    ids: TopicId[],
    step: (current: number, id: TopicId) => number,
  ): Promise<InterestChange[]> {
    const uniq = [...new Set(ids)].filter(Boolean);
    if (uniq.length === 0) return [];
    return this.serialize(async () => {
      const tree = await this.getTree();
      const changes: InterestChange[] = [];
      for (const id of uniq) {
        const node = tree[id] ?? newNode(id);
        if (node.locked) continue; // user pinned this topic
        const next = clampAffinity(step(node.interest, id));
        if (next === node.interest && tree[id]) continue;
        changes.push({ id, before: tree[id] ? node.interest : null, after: next });
        node.interest = next;
        tree[id] = node;
      }
      if (changes.length > 0) await this.setTree(tree);
      return changes;
    });
  }

  /**
   * Take changes of `updateInterests` back exactly: a topic gets the affinity it
   * had, one that didn't exist goes again. If something else moved an affinity
   * since, only the step itself is subtracted; one locked since stays as it is, and
   * so does one that was `renamed` and doesn't show the change (it may be another
   * topic's).
   */
  async revertInterests(changes: readonly InterestChange[]): Promise<void> {
    if (changes.length === 0) return;
    await this.serialize(async () => {
      const tree = await this.getTree();
      for (const { id, before, after, renamed } of changes) {
        const node = tree[id];
        if (!node || node.locked) continue;
        const untouched = node.interest === after;
        if (renamed && !untouched) continue;
        const isNew = before === null && node.df === 0 && node.parents.length === 0 && node.children.length === 0;
        if (untouched && isNew) delete tree[id];
        else node.interest = untouched ? (before ?? neutral()) : clampAffinity(node.interest - (after - (before ?? neutral())));
      }
      await this.setTree(tree);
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
