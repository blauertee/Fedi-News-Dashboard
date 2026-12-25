import type { LockRunner } from "../platform/sync/LockRunner.js";
import { REFRESH_LOCK } from "./RefreshProtocol.js";
import { getConfig } from "../config/Config.js";
import { createLogger } from "../util/log.js";

const log = createLogger("scheduler");

/** Where the scheduler learns whether the page is in the background. */
export interface VisibilitySource {
  hidden(): boolean;
  /** Called on every visibility change; returns an unsubscribe function. */
  subscribe(onChange: () => void): () => void;
}

/** `document.visibilityState` — the default for a page context. */
export const documentVisibility: VisibilitySource = {
  hidden: () => document.hidden,
  subscribe(onChange) {
    document.addEventListener("visibilitychange", onChange);
    return () => document.removeEventListener("visibilitychange", onChange);
  },
};

export interface SchedulerDeps {
  /** Cross-tab lock; the refresh runs only while holding `REFRESH_LOCK`. */
  locks: LockRunner;
  /**
   * The persisted time of the last *successful* refresh (shared by every tab
   * and, later, the extension background). The task is expected to write it on
   * success; the scheduler only reads it.
   */
  lastRefreshAt: () => Promise<number | null>;
  visibility?: VisibilitySource;
  now?: () => number;
}

/**
 * Drives the periodic background refresh. One rule decides everything: **a
 * refresh runs only when `intervalMs` has elapsed since the last successful
 * refresh — by any tab** (the timestamp is persisted, not per-tab memory).
 *
 *  - A timer is armed for exactly when the interval will elapse; when it fires
 *    (or the tab becomes visible) the scheduler re-checks the persisted time.
 *    Becoming visible therefore never triggers an early refresh — it only
 *    catches up when one is actually due (e.g. the tab was hidden at the time).
 *  - Hidden tabs don't refresh (don't burn data in the background); they catch
 *    up on becoming visible if a refresh is due.
 *  - The task runs under the cross-tab `REFRESH_LOCK` (Web Locks) taken with
 *    `ifAvailable`: if another tab — or a future extension background refresher
 *    taking the same lock — is already refreshing, this tab skips the tick
 *    (picking the result up from the holder's broadcast / the wall cache) and
 *    re-checks after `refresh.scheduler.retryMs` — by then the holder has
 *    written the timestamp, so the re-check just re-arms for the next interval.
 *    Inside the lock the timestamp is re-checked, so a tab that got the lock
 *    right after another finished doesn't repeat its refresh.
 *  - After a failure the scheduler backs off for the same `retryMs` (visibility
 *    changes included), so an offline machine isn't hammered on every tab
 *    switch.
 *
 * Interval ≤ 0 disables periodic refresh (`runNow` still works).
 */
export class RefreshScheduler {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private unsubscribe: (() => void) | null = null;
  private running = false;
  private intervalMs = 0;
  private task: (() => Promise<void>) | null = null;
  private retryAfter = 0;
  private generation = 0;
  private readonly visibility: VisibilitySource;
  private readonly now: () => number;

  constructor(private readonly deps: SchedulerDeps) {
    this.visibility = deps.visibility ?? documentVisibility;
    this.now = deps.now ?? Date.now;
  }

  /**
   * Start (or restart, e.g. after the interval setting changed) the loop and
   * immediately check whether a refresh is due — so opening a tab whose last
   * refresh (by any tab) is older than the interval refreshes at once, and one
   * opened within the interval waits for exactly the remainder.
   */
  start(intervalMs: number, task: () => Promise<void>): Promise<void> {
    this.stop();
    this.task = task;
    this.intervalMs = intervalMs;
    if (intervalMs <= 0) {
      log.info("refresh disabled (interval <= 0)");
      return Promise.resolve();
    }
    this.unsubscribe = this.visibility.subscribe(() => {
      if (!this.visibility.hidden()) void this.check();
    });
    log.info("refresh scheduler started", { intervalMs });
    return this.check();
  }

  stop(): void {
    this.generation++;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  /**
   * Refresh now if due (timer, visibility, start). Guarded: never overlaps a
   * running refresh in this tab, skips while hidden, respects the failure
   * backoff, and re-arms the timer for the next due time.
   */
  async check(): Promise<void> {
    const gen = this.generation;
    if (this.running || !this.task || this.intervalMs <= 0) return;
    if (this.visibility.hidden()) return; // catch up on visibilitychange instead
    if (this.now() < this.retryAfter) {
      this.arm(this.retryAfter - this.now(), gen);
      return;
    }
    const wait = await this.untilDue();
    if (gen !== this.generation) return; // stopped/restarted meanwhile
    if (wait > 0) {
      this.arm(wait, gen);
      return;
    }
    const outcome = await this.run({ ifAvailable: true, force: false });
    if (gen !== this.generation) return;
    if (outcome === "busy" || outcome === "failed") {
      this.retryAfter = this.now() + getConfig().refresh.scheduler.retryMs;
      this.arm(this.retryAfter - this.now(), gen);
    } else {
      // Normally the task wrote a fresh timestamp; if it didn't (nothing to
      // refresh), wait a full interval rather than spin.
      const next = await this.untilDue();
      this.arm(next > 0 ? next : this.intervalMs, gen);
    }
  }

  /**
   * Run one refresh regardless of the interval (boot with refresh disabled, a
   * manual trigger) — still under the cross-tab lock, waiting for it if
   * another context holds it.
   */
  async runNow(task?: () => Promise<void>): Promise<void> {
    if (task) this.task = task;
    await this.run({ ifAvailable: false, force: true });
  }

  /** ms until a refresh is due (0 = due now), from the persisted timestamp. */
  private async untilDue(): Promise<number> {
    if (this.intervalMs <= 0) return Infinity;
    const last = await this.deps.lastRefreshAt();
    if (last == null) return 0;
    return Math.max(0, last + this.intervalMs - this.now());
  }

  /**
   * `ran` — refreshed; `skipped` — another context refreshed meanwhile; `busy`
   * — another context holds the lock right now; `failed` — the task threw.
   */
  private async run(opts: {
    ifAvailable: boolean;
    force: boolean;
  }): Promise<"ran" | "skipped" | "busy" | "failed"> {
    const task = this.task;
    if (this.running || !task) return "busy";
    this.running = true;
    try {
      const result = await this.deps.locks.run(
        REFRESH_LOCK,
        async () => {
          // Another context may have refreshed while we waited for the lock.
          if (!opts.force && (await this.untilDue()) > 0) return false;
          await task();
          return true;
        },
        { ifAvailable: opts.ifAvailable },
      );
      this.retryAfter = 0;
      if (!result.acquired) {
        log.info("another tab is refreshing; skipping this tick");
        return "busy";
      }
      if (!result.value) {
        log.info("refreshed meanwhile by another tab; skipping");
        return "skipped";
      }
      return "ran";
    } catch (err) {
      log.warn("refresh failed; backing off", { err: String(err) });
      return "failed";
    } finally {
      this.running = false;
    }
  }

  private arm(delayMs: number, gen: number): void {
    if (gen !== this.generation || !Number.isFinite(delayMs)) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.check();
    }, Math.max(0, delayMs));
  }
}
