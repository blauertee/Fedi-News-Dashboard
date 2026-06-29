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
  private running = false;
  private intervalMs = 0;
  private task: (() => Promise<void>) | null = null;
  private readonly onVisible = (): void => {
    if (!document.hidden) void this.tick();
  };

  /** Start (or restart) the loop. Safe to call again to change the interval. */
  start(intervalMs: number, task: () => Promise<void>): void {
    this.stop();
    this.task = task;
    this.intervalMs = intervalMs;
    if (intervalMs <= 0) {
      log.info("refresh disabled (interval <= 0)");
      return;
    }
    this.timer = setInterval(() => void this.tick(), intervalMs);
    document.addEventListener("visibilitychange", this.onVisible);
    log.info("refresh scheduler started", { intervalMs });
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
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
