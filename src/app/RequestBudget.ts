/**
 * A per-tick allowance of API requests, shared by every optional request a
 * refresh tick makes (pending-card re-checks, then sharer-status re-fetches —
 * `refresh.statsUpdater.requestBudget`, in the background
 * `refresh.background.requestBudget`). Timeline pages aren't charged: they are
 * already bounded by `pipeline.timelineSource.maxPages`. One budget object is
 * created per tick and handed down, so the bound holds for the tick as a whole
 * however the work is split between stages.
 */
export class RequestBudget {
  private left: number;
  private used = 0;

  constructor(limit: number) {
    this.left = Math.max(0, Math.floor(limit));
  }

  /** Requests still available this tick. */
  get remaining(): number {
    return this.left;
  }

  /** Requests granted so far this tick. */
  get spent(): number {
    return this.used;
  }

  /** Reserve up to `n` requests; returns how many were granted (0…n). */
  take(n = 1): number {
    const granted = Math.max(0, Math.min(this.left, Math.floor(n)));
    this.left -= granted;
    this.used += granted;
    return granted;
  }

  /** Stop granting anything for the rest of the tick (e.g. after a 429). */
  exhaust(): void {
    this.left = 0;
  }
}
