import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import type { TopicId, TopicNode, TopicTree } from "../domain/taxonomy.js";
import { getConfig } from "../config/Config.js";
import { topicLabel } from "./TagNormalizer.js";

const TREE_KEY = "topics:tree";
/** Bump when the TopicTree/TopicNode shape changes (see AGENTS.md). Rev 2:
 *  `interest` is now a 0..1 affinity (neutral 0.5) and nodes carry `locked`. */
const TREE_REVISION = 2;

/**
 * The persistent backend for the topic tree and each topic's affinity + lock
 * state. Lives in the portable PROFILE tier (export/import, syncs across
 * devices). The tree *structure* (parents/children) is filled in by
 * `TopicHierarchy.recompute`; this store owns persistence and the per-node
 * `df` snapshot, `interest` (0..1 affinity), and `locked` flag.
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

  /** Replace the tree wholesale (used by the hierarchy recompute). */
  async setTree(tree: TopicTree): Promise<void> {
    await this.storage.set("PROFILE", TREE_KEY, tree, TREE_REVISION);
  }

  /** Ensure each topic exists as a node and bump its df snapshot. */
  async observe(topics: TopicId[]): Promise<void> {
    const uniq = [...new Set(topics)].filter(Boolean);
    if (uniq.length === 0) return;
    await this.serialize(async () => {
      const tree = await this.getTree();
      for (const id of uniq) {
        const node = tree[id] ?? newNode(id);
        node.df += 1;
        tree[id] = node;
      }
      await this.setTree(tree);
    });
  }

  /** A topic's affinity (0..1), or the neutral default if unseen. */
  async getInterest(id: TopicId): Promise<number> {
    return (await this.getTree())[id]?.interest ?? neutral();
  }

  /** Set a topic's affinity (0..1), creating the node if needed. */
  async setInterest(id: TopicId, value: number): Promise<void> {
    if (!id) return;
    await this.serialize(async () => {
      const tree = await this.getTree();
      const node = tree[id] ?? newNode(id);
      node.interest = value;
      tree[id] = node;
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

/** The neutral affinity from config (0.5 by default). */
function neutral(): number {
  return getConfig().ui.interests.neutral;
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
