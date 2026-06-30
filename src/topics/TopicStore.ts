import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import type { TopicId, TopicNode, TopicTree } from "../domain/taxonomy.js";
import { topicLabel } from "./TagNormalizer.js";

const TREE_KEY = "topics:tree";
/** Bump when the TopicTree/TopicNode shape changes (see AGENTS.md). */
const TREE_REVISION = 1;

/**
 * The persistent backend for the topic tree and each topic's interest/priority
 * value. Lives in the portable PROFILE tier (export/import, syncs across
 * devices). The tree *structure* (parents/children) is filled in by
 * `TopicHierarchy.recompute`; this store owns persistence and the per-node
 * `df` snapshot + `interest` value.
 *
 * Writes are serialized so concurrent `observe`/`setInterest` calls (enrichment
 * runs in parallel) don't clobber each other through read-modify-write races.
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

  async getInterest(id: TopicId): Promise<number> {
    return (await this.getTree())[id]?.interest ?? 0;
  }

  /** Set a topic's interest/priority, creating the node if needed. */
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

  /** All interests as a flat map, for the scorer. */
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

function newNode(id: TopicId): TopicNode {
  return { id, label: topicLabel(id), parents: [], children: [], df: 0, interest: 0 };
}
