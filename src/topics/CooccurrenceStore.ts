import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import type { TopicId } from "../domain/taxonomy.js";

/**
 * Accumulates the raw statistics the topic hierarchy is derived from:
 *
 *   - `df(t)`      — document frequency: how many items carry topic `t`.
 *   - `co(a, b)`   — how many items carry both `a` and `b`.
 *   - `N`          — total items observed.
 *
 * Updated cheaply per item (one `observe` call with that item's topic set);
 * the expensive hierarchy recompute reads these back in batch. Bulky and fully
 * recomputable, so it lives in the CACHE tier (never exported).
 */
export class CooccurrenceStore {
  constructor(private readonly storage: StorageFacade) {}

  /** Fold one item's normalized topic set into the counts. */
  async observe(_topics: TopicId[]): Promise<void> {
    void this.storage;
    throw new Error("CooccurrenceStore.observe not implemented (Phase 1C)");
  }

  /** Total items observed (the `N` used for idf and conditional probs). */
  async total(): Promise<number> {
    throw new Error("CooccurrenceStore.total not implemented (Phase 1C)");
  }

  /** Document frequency for a topic. */
  async df(_topic: TopicId): Promise<number> {
    throw new Error("CooccurrenceStore.df not implemented (Phase 1C)");
  }

  /** Joint count of two topics co-occurring on the same item. */
  async cooccurrence(_a: TopicId, _b: TopicId): Promise<number> {
    throw new Error("CooccurrenceStore.cooccurrence not implemented (Phase 1C)");
  }
}
