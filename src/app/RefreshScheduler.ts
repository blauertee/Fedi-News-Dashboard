import type { LockRunner } from "../platform/sync/LockRunner.js";
import { REFRESH_LOCK } from "./RefreshProtocol.js";
import { withDeadline } from "../platform/sync/Deadline.js";
import { retryAtOf } from "../platform/net/NetErrors.js";
import { getConfig } from "../config/Config.js";
import { createLogger } from "../util/log.js";
import { MAX_TIMER_MS } from "../util/timer.js";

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

/** A refresh run. `signal` aborts once the run is abandoned (see `withDeadline`). */
export type RefreshTask = (signal: AbortSignal) => Promise<void>;

/**
 * `ran` — refreshed; `skipped` — another context refreshed meanwhile; `busy`
 * — another context (or this tab) holds the lock right now; `failed` — the
 * task threw or overran `refresh.scheduler.taskTimeoutMs`.
 */
export type RefreshOutcome = "ran" | "skipped" | "busy" | "failed";

/** Progress the UI (header status) follows. */
export type SchedulerEvent =
  | { type: "started" }
  | { type: "finished"; outcome: RefreshOutcome; error?: unknown };

interface RunOptions {
  ifAvailable: boolean;
  mode: "due" | "force" | "unlessChanged";
  before?: number | null;
}

export interface SchedulerDeps {
  /** Cross-tab lock; the refresh runs only while holding `REFRESH_LOCK`. */
  locks: LockRunner;
  /**
   * The persisted time of the last *successful* refresh (shared by every tab
   * and the Firefox extension background). The task is expected to write it on
   * success; the scheduler only reads it.
   */
  lastRefreshAt: () => Promise<number | null>;
  visibility?: VisibilitySource;
  now?: () => number;
  /** Told when a run starts (inside the lock) and how every attempt ended. */
  onEvent?: (event: SchedulerEvent) => void;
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
 *    `ifAvailable`: if another tab — or the Firefox extension's background refresher
 *    taking the same lock — is already refreshing, this tab skips the tick
 *    (picking the result up from the holder's broadcast / the saved pool) and
 *    re-checks after `refresh.scheduler.retryMs` — by then the holder has
 *    written the timestamp, so the re-check just re-arms for the next interval.
 *    Inside the lock the timestamp is re-checked, so a tab that got the lock
 *    right after another finished doesn't repeat its refresh.
 *  - After a failure the scheduler backs off for the same `retryMs` (visibility
 *    changes included), so an offline machine isn't hammered on every tab
 *    switch — or until the server's rate-limit window reopens, if that's later.
 *  - Every run is bounded by `refresh.scheduler.taskTimeoutMs`: a hung run is
 *    abandoned (its `signal` aborts so it can't commit anything) and the lock is
 *    released, so one stuck tab can't block every other tab's refresh.
 *  - `refreshNow()` is the manual "refresh" button: it waits for the lock, but
 *    if another context refreshed while it waited it adopts that instead of
 *    fetching again.
 *
 * Interval ≤ 0 disables periodic refresh (`runNow` still works).
 */
export class RefreshScheduler {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private unsubscribe: (() => void) | null = null;
  /** The attempt under way in this tab. */
  private running: Promise<{ outcome: RefreshOutcome; error?: unknown }> | null = null;
  /** The periodic loop is on (`start` with an interval, until `stop`). */
  private active = false;
  private intervalMs = 0;
  private task: RefreshTask | null = null;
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
  start(intervalMs: number, task: RefreshTask): Promise<void> {
    this.stop();
    this.task = task;
    this.intervalMs = intervalMs;
    if (intervalMs <= 0) {
      log.info("refresh disabled (interval <= 0)");
      return Promise.resolve();
    }
    this.active = true;
    this.unsubscribe = this.visibility.subscribe(() => {
      if (!this.visibility.hidden()) void this.check();
    });
    log.info("refresh scheduler started", { intervalMs });
    return this.check();
  }

  stop(): void {
    this.generation++;
    this.active = false;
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
    const { outcome, error } = await this.run({ ifAvailable: true, mode: "due" });
    await this.rearm(outcome, error);
  }

  /**
   * Run one refresh regardless of the interval (boot with refresh disabled) —
   * still under the cross-tab lock, waiting for it if another context holds it.
   */
  async runNow(task?: RefreshTask): Promise<RefreshOutcome> {
    if (task) this.task = task;
    return (await this.run({ ifAvailable: false, mode: "force" })).outcome;
  }

  /**
   * The manual refresh: wait for the lock, then refresh — unless another
   * context completed a refresh while we waited (the shared timestamp moved),
   * in which case that result is adopted (`skipped`) instead of fetching twice.
   * Ignores the failure backoff (the user asked), then re-arms the timer.
   */
  async refreshNow(task?: RefreshTask): Promise<RefreshOutcome> {
    if (task) this.task = task;
    // Coming back to a tab makes the loop refresh as well, perhaps while we ask for the
    // time: what comes of that is what was asked for.
    let before: number | null;
    do {
      const own = await this.running;
      if (own && own.outcome !== "busy") return own.outcome;
      before = await this.deps.lastRefreshAt();
    } while (this.running);
    const { outcome, error } = await this.run({ ifAvailable: false, mode: "unlessChanged", before });
    await this.rearm(outcome, error);
    return outcome;
  }

  /** Forget the failure backoff (e.g. the browser just came back online). */
  resetBackoff(): void {
    this.retryAfter = 0;
  }

  /**
   * After an attempt: back off on failure/busy, else arm for the next due time.
   * Applies to the loop as it is *now*: if `start` ran again during the attempt
   * (a changed interval), its own check found this tab busy and armed nothing,
   * so it is up to this one to keep the loop alive.
   */
  private async rearm(outcome: RefreshOutcome, error: unknown): Promise<void> {
    const gen = this.generation;
    const backOff = outcome === "busy" || outcome === "failed";
    // A rate limit says exactly when to come back; never sooner than retryMs.
    if (backOff) this.retryAfter = Math.max(this.now() + getConfig().refresh.scheduler.retryMs, retryAtOf(error) ?? 0);
    // A page that opens asks before the loop is on: what came of that holds for the loop's first check.
    if (!this.active) return;
    if (backOff) this.arm(this.retryAfter - this.now(), gen);
    else {
      // Normally the task wrote a fresh timestamp; if it didn't (nothing to
      // refresh), wait a full interval rather than spin.
      const next = await this.untilDue();
      if (gen !== this.generation) return;
      this.arm(next > 0 ? next : this.intervalMs, gen);
    }
  }

  /** ms until a refresh is due (0 = due now), from the persisted timestamp. */
  private async untilDue(): Promise<number> {
    if (this.intervalMs <= 0) return Infinity;
    const last = await this.deps.lastRefreshAt();
    // A time in the future was written while the clock was wrong: it says
    // nothing, and waiting for it could mean no refresh for a very long time.
    if (last == null || last > this.now()) return 0;
    return Math.max(0, last + this.intervalMs - this.now());
  }

  /**
   * One attempt under the lock. `mode`: `due` — only if the interval elapsed
   * (re-checked inside the lock); `force` — always; `unlessChanged` — unless
   * the shared timestamp moved away from `before` while waiting.
   */
  private run(opts: RunOptions): Promise<{ outcome: RefreshOutcome; error?: unknown }> {
    // Not an attempt (this tab is already refreshing, its own events will report): no event.
    if (this.running || !this.task) return Promise.resolve({ outcome: "busy" });
    this.running = this.attempt(this.task, opts).finally(() => (this.running = null));
    return this.running;
  }

  private async attempt(task: RefreshTask, opts: RunOptions): Promise<{ outcome: RefreshOutcome; error?: unknown }> {
    const report = (outcome: RefreshOutcome, error?: unknown): { outcome: RefreshOutcome; error?: unknown } => {
      this.deps.onEvent?.(error === undefined ? { type: "finished", outcome } : { type: "finished", outcome, error });
      return error === undefined ? { outcome } : { outcome, error };
    };
    try {
      const result = await this.deps.locks.run(
        REFRESH_LOCK,
        async () => {
          // Another context may have refreshed while we waited for the lock.
          if (opts.mode === "due" && (await this.untilDue()) > 0) return false;
          if (opts.mode === "unlessChanged" && (await this.deps.lastRefreshAt()) !== opts.before) {
            return false;
          }
          this.deps.onEvent?.({ type: "started" });
          // Bounded, so a hung run releases the lock (see withDeadline).
          await withDeadline(getConfig().refresh.scheduler.taskTimeoutMs, task);
          return true;
        },
        { ifAvailable: opts.ifAvailable },
      );
      this.retryAfter = 0;
      if (!result.acquired) {
        log.info("another tab is refreshing; skipping this tick");
        return report("busy");
      }
      if (!result.value) {
        log.info("refreshed meanwhile by another tab; skipping");
        return report("skipped");
      }
      return report("ran");
    } catch (err) {
      log.warn("refresh failed; backing off", { err: String(err) });
      return report("failed", err);
    }
  }

  private arm(delayMs: number, gen: number): void {
    if (gen !== this.generation || !Number.isFinite(delayMs)) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.check();
    }, Math.min(Math.max(0, delayMs), MAX_TIMER_MS));
  }
}
