import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import type { OutletBaselineStats } from "../domain/models.js";
import { OutletBaseline } from "./OutletBaseline.js";
import { getConfig } from "../config/Config.js";

const KEY = "outletBaselines";
/** Bump when the stored baseline shape changes (see AGENTS.md). Rev 3: the
 *  baseline is now a per-outlet ring buffer of log-engagement values keyed by
 *  canonical URL (was Welford `{count,mean,m2}`), so a refresh can overwrite an
 *  item's sample with its matured engagement (see docs/SCORING.md §1). */
const REVISION = 3;

/** One outlet's bounded log-engagement window: parallel arrays of the sampled
 *  canonical URLs and their `ln(1+E)` values, oldest first. */
interface RingBuffer {
  /** Canonical URLs, in insertion order (oldest at index 0). */
  u: string[];
  /** Matching `ln(1+E)` samples. */
  x: number[];
}

type Buffers = Record<string, RingBuffer>;

/** One log-engagement observation to fold into the baselines. */
export interface BaselineSample {
  domain: string;
  /** Canonical URL — the ring-buffer key, so a later refresh overwrites the
   *  same slot instead of appending a duplicate. */
  url: string;
  /** `ln(1 + E)` for this item at observation time. */
  value: number;
  /** What the item may have been recorded as before: that sample goes. */
  was?: { domain: string; url: string };
}

/**
 * A read-only view over the buffers computed once per run: per-outlet stats on
 * demand (memoized) and the pooled all-outlets stats. The `Ranker` reads this
 * to blend an outlet against the pool and z-score an item.
 */
export class BaselineSnapshot {
  private readonly outletCache = new Map<string, OutletBaselineStats>();
  private pooledCache: OutletBaselineStats | null = null;

  constructor(private readonly buffers: Buffers) {}

  /** Stats over one outlet's window (empty stats if unseen). */
  outlet(domain: string): OutletBaselineStats {
    let stats = this.outletCache.get(domain);
    if (!stats) {
      stats = OutletBaseline.stats(this.buffers[domain]?.x ?? []);
      this.outletCache.set(domain, stats);
    }
    return stats;
  }

  /** Stats pooled across every outlet's window (the fresh-outlet fallback). */
  pooled(): OutletBaselineStats {
    if (!this.pooledCache) {
      const all: number[] = [];
      for (const buf of Object.values(this.buffers)) all.push(...buf.x);
      this.pooledCache = OutletBaseline.stats(all);
    }
    return this.pooledCache;
  }
}

/**
 * Persistent home for the per-outlet engagement ring buffers the `Ranker` turns
 * into a `popularity` z-score. Each outlet keeps its last `BASELINE_WINDOW`
 * log-engagement samples keyed by canonical URL:
 *
 *   - **first sight** (`insertNew: true`, the pipeline) pushes a new sample,
 *     evicting the oldest when the window is full;
 *   - **refresh** (`insertNew: false`, the `StatsUpdater`) overwrites an
 *     existing sample with the item's matured engagement, and ignores items
 *     that have already aged out of the window.
 *
 * Keying by URL means an item is represented **once** — no double-count — and
 * the baseline matures in lockstep with the items it is compared against. Bulky
 * and fully recomputable from the feed, so it lives in the CACHE tier (never
 * exported, dropped on logout). Writes are serialized so concurrent folds don't
 * lose updates through a read-modify-write race.
 */
export class OutletBaselineStore {
  private chain: Promise<void> = Promise.resolve();

  constructor(private readonly storage: StorageFacade) {}

  private async getBuffers(): Promise<Buffers> {
    return (await this.storage.get<Buffers>("CACHE", KEY, REVISION)) ?? {};
  }

  /** A snapshot over the current buffers without mutating anything. */
  async snapshot(): Promise<BaselineSnapshot> {
    return new BaselineSnapshot(await this.getBuffers());
  }

  /**
   * Fold a batch of samples into the ring buffers and persist, returning a
   * snapshot over the updated buffers so the caller scores against exactly the
   * stats it just wrote. `insertNew` distinguishes first-sight inserts (pipeline)
   * from refresh overwrites (`StatsUpdater`), which never introduce new samples.
   */
  async record(
    samples: Iterable<BaselineSample>,
    opts: { insertNew: boolean },
  ): Promise<BaselineSnapshot> {
    return this.serialize(async () => {
      const cap = Math.max(1, getConfig().ranking.BASELINE_WINDOW);
      const buffers = await this.getBuffers();
      for (const { domain, url, value, was } of samples) {
        const old = was && buffers[was.domain];
        const before = old ? old.u.indexOf(was.url) : -1;
        if (old && before >= 0) {
          old.u.splice(before, 1);
          old.x.splice(before, 1);
        }
        const buf = (buffers[domain] ??= { u: [], x: [] });
        const at = buf.u.indexOf(url);
        if (at >= 0) {
          buf.x[at] = value; // same item, matured engagement — overwrite in place
          continue;
        }
        if (!opts.insertNew) continue; // aged out of the window; refresh skips it
        buf.u.push(url);
        buf.x.push(value);
        while (buf.u.length > cap) {
          buf.u.shift();
          buf.x.shift();
        }
      }
      await this.storage.set("CACHE", KEY, buffers, REVISION);
      return new BaselineSnapshot(buffers);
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
