import { createLogger } from "../util/log.js";

const log = createLogger("scheduler");

/**
 * Drives the periodic background refresh on the dev page: a plain interval with
 * an in-flight guard (never overlap two refreshes) that pauses while the tab is
 * hidden and catches up on focus. The refresh work itself is DOM-free
 * (`FeedRefresher`), so a future browser-extension background worker would swap
 * this driver for `chrome.alarms` calling the same refresh callback — the data
 * path is identical. Interval ≤ 0 disables refresh.
 */
export class RefreshScheduler {
  private timer: ReturnType<typeof setInterval> | null = null;
  private firstTimer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private intervalMs = 0;
  private task: (() => Promise<void>) | null = null;
  private readonly onVisible = (): void => {
    if (!document.hidden) void this.tick();
  };

  /**
   * Start (or restart) the loop. Safe to call again to change the interval.
   * `initialDelayMs` (default = `intervalMs`) sets when the *first* tick fires;
   * pass a smaller value when the feed was fetched recently (e.g. a reload
   * within the interval) so the next fetch lands exactly one interval after the
   * last one rather than a full interval from now.
   */
  start(intervalMs: number, task: () => Promise<void>, initialDelayMs = intervalMs): void {
    this.stop();
    this.task = task;
    this.intervalMs = intervalMs;
    if (intervalMs <= 0) {
      log.info("refresh disabled (interval <= 0)");
      return;
    }
    document.addEventListener("visibilitychange", this.onVisible);
    const beginInterval = (): void => {
      this.timer = setInterval(() => void this.tick(), intervalMs);
    };
    if (initialDelayMs >= intervalMs) {
      beginInterval(); // first tick after a full interval (default cadence)
    } else {
      // Reload within the interval: defer the first tick to when the interval
      // since the last fetch elapses, then settle onto the normal cadence.
      this.firstTimer = setTimeout(() => {
        this.firstTimer = null;
        void this.tick();
        beginInterval();
      }, Math.max(0, initialDelayMs));
    }
    log.info("refresh scheduler started", { intervalMs, initialDelayMs });
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.firstTimer) clearTimeout(this.firstTimer);
    this.timer = null;
    this.firstTimer = null;
    document.removeEventListener("visibilitychange", this.onVisible);
  }

  /** Run one refresh now (used on resume / manual trigger), guarded. */
  async tick(): Promise<void> {
    if (this.running || !this.task) return;
    if (document.hidden) return; // dev page: don't burn data in the background
    this.running = true;
    try {
      await this.task();
    } catch (err) {
      log.error("refresh failed", err);
    } finally {
      this.running = false;
    }
  }
}
