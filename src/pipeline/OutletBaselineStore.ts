import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import type { OutletBaselineStats } from "../domain/models.js";
import { OutletBaseline } from "./OutletBaseline.js";

const KEY = "outletBaselines";
/** Bump when the stored baseline shape changes (see AGENTS.md). Rev 2: the
 *  baseline now tracks log-engagement `ln(1+E)` rather than raw `E`. */
const REVISION = 2;

/** Reserved pseudo-domain for the pooled, all-outlets baseline (used as the
 *  fallback for outlets below `MIN_SAMPLE`). Never a real hostname. */
export const GLOBAL_KEY = "*";

/**
 * Persistent home for the per-outlet engagement baselines the `Ranker` turns
 * into a `popularity` z-score. The baseline is **rolling**: each run folds its
 * items' engagement into the stored Welford stats, so an outlet is judged
 * against its own history across sessions, not just the current load. Bulky and
 * fully recomputable from the feed, so it lives in the CACHE tier (never
 * exported, dropped on logout).
 *
 * Writes are serialized so concurrent folds don't lose updates through a
 * read-modify-write race.
 */
export class OutletBaselineStore {
  private chain: Promise<void> = Promise.resolve();

  constructor(private readonly storage: StorageFacade) {}

  /** Every outlet's stats (empty map if nothing stored yet). */
  async getAll(): Promise<Record<string, OutletBaselineStats>> {
    return (
      (await this.storage.get<Record<string, OutletBaselineStats>>("CACHE", KEY, REVISION)) ?? {}
    );
  }

  /** One outlet's stats, or an empty baseline if unseen. */
  async get(domain: string): Promise<OutletBaselineStats> {
    return (await this.getAll())[domain] ?? OutletBaseline.empty();
  }

  /**
   * Fold a batch of `domain -> engagement values` into the rolling baselines
   * and persist, returning the updated snapshot so the caller can score against
   * the same stats it just wrote.
   */
  async fold(
    samples: Iterable<{ domain: string; value: number }>,
  ): Promise<Record<string, OutletBaselineStats>> {
    return this.serialize(async () => {
      const all = await this.getAll();
      for (const { domain, value } of samples) {
        all[domain] = OutletBaseline.update(all[domain] ?? OutletBaseline.empty(), value);
        // Also fold into the pooled baseline so new outlets have a fallback.
        all[GLOBAL_KEY] = OutletBaseline.update(all[GLOBAL_KEY] ?? OutletBaseline.empty(), value);
      }
      await this.storage.set("CACHE", KEY, all, REVISION);
      return all;
    });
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
