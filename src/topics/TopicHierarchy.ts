import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import type { CooccurrenceStore } from "./CooccurrenceStore.js";
import type { TopicId, TopicNode, TopicTree } from "../domain/taxonomy.js";
import type { TopicKnobs } from "../config/settings.js";

/**
 * Derives the topic tree from co-occurrence statistics by **subsumption**
 * (Sanderson & Croft): a general tag that a niche tag almost always appears
 * alongside is treated as the niche tag's parent.
 *
 * For candidate parent A and child C, using counts from the `CooccurrenceStore`:
 *
 *   P(A | C) = co(A, C) / df(C)
 *
 * A subsumes C (A becomes a parent of C) when:
 *   - P(A | C) >= SUBSUMPTION_MIN          (C's items nearly always carry A),
 *   - df(A) > df(C)                         (the parent is strictly more common),
 *   - P(A | C) > P(C | A)                   (the relation is asymmetric).
 *
 * That yields a DAG. A transitive reduction (drop A->C when A->B->C exists) plus
 * keeping each child's most specific parent collapses it to a tree. `SEED_TOPIC_ROOTS`
 * are inserted as pre-existing top-level nodes; any tag whose df clears
 * `ROOT_EMERGENCE_DF` but that nothing subsumes becomes its own emergent root —
 * so the tree is anchored but open. Only tags past `MIN_TAG_DF` enter at all.
 *
 * Recompute is batch/periodic (e.g. after a backfill window), not per-item,
 * because the stream is progressive. The derived tree is portable user context,
 * so it persists to the PROFILE tier.
 */
export class TopicHierarchy {
  constructor(
    private readonly storage: StorageFacade,
    private readonly cooccurrence: CooccurrenceStore,
    private readonly knobs: TopicKnobs,
  ) {}

  /** Rebuild the tree from current co-occurrence counts and persist it. */
  async recompute(): Promise<TopicTree> {
    void this.storage;
    void this.cooccurrence;
    void this.knobs;
    throw new Error("TopicHierarchy.recompute not implemented (Phase 1C)");
  }

  /** Load the last derived tree from PROFILE. */
  async current(): Promise<TopicTree> {
    throw new Error("TopicHierarchy.current not implemented (Phase 1C)");
  }

  /** The ancestor chain (most specific first) up to a root. */
  ancestorsOf(_tree: TopicTree, _id: TopicId): TopicNode[] {
    throw new Error("TopicHierarchy.ancestorsOf not implemented (Phase 1C)");
  }
}
