import type { ErrorKind } from "../platform/net/NetErrors.js";
import { getConfig } from "../config/Config.js";

/**
 * The extension background's scheduling rules, as pure functions of their
 * inputs — so `npm test` can pin every decision (due / not due, disabled,
 * signed out, away, offline, back-off after a failure or a rate limit, a
 * rejected sign-in) without a browser. `BackgroundRefresher` gathers the inputs
 * and acts on the answers.
 */

/** What `idle.queryState` reports (Firefox never says `locked`); `null` where the API is missing (Firefox for Android). */
export type IdleState = "active" | "idle" | "locked" | null;

/**
 * The background's own memory between wake-ups (CACHE; an event page keeps
 * nothing in globals). Failures of the background only — a tab's failures back
 * off in the tab's own scheduler.
 */
export interface BackgroundState {
  /** Consecutive failed background runs (0 after a success). */
  failures: number;
  /** Don't try again before this (epoch ms; 0 = no back-off). */
  retryAfter: number;
  /**
   * When the server last rejected the sign-in (401), or 0. While no refresh
   * has succeeded since — the user hasn't signed in again in a tab — the
   * background stays quiet instead of repeating a request that can't work.
   */
  authRejectedAt: number;
}

export const INITIAL_STATE: BackgroundState = { failures: 0, retryAfter: 0, authRejectedAt: 0 };

export interface BackgroundInputs {
  now: number;
  /** The "Keep news up to date in the background" setting. */
  enabled: boolean;
  signedIn: boolean;
  /** The user's refresh interval (`REFRESH_INTERVAL_MS`); ≤ 0 = refresh turned off. */
  intervalMs: number;
  /** The shared last successful refresh (any tab, or the background). */
  lastRefreshAt: number | null;
  online: boolean;
  idle: IdleState;
  state: BackgroundState;
}

export type SkipReason =
  | "disabled"
  | "intervalOff"
  | "signedOut"
  | "authRejected"
  | "backoff"
  | "offline"
  | "away"
  | "notDue";

export type BackgroundDecision = { run: true } | { run: false; reason: SkipReason };

/**
 * How often the background may refresh: the user's interval, but never more
 * often than `refresh.background.minIntervalMs`. `Infinity` when refreshing is
 * turned off (interval ≤ 0).
 */
export function backgroundIntervalMs(intervalMs: number): number {
  if (intervalMs <= 0) return Infinity;
  return Math.max(intervalMs, getConfig().refresh.background.minIntervalMs);
}

/** Whether a refresh is due by the shared timestamp alone. */
export function isDue(intervalMs: number, lastRefreshAt: number | null, now: number): boolean {
  const every = backgroundIntervalMs(intervalMs);
  if (!Number.isFinite(every)) return false;
  // A time in the future was written while the clock was wrong: it says nothing
  // (as in `RefreshScheduler`), and waiting for it could take years.
  if (lastRefreshAt == null || lastRefreshAt > now) return true;
  return now - lastRefreshAt >= every;
}

/** Should this wake-up refresh? Cheapest reasons first; never touches the network. */
export function decide(i: BackgroundInputs): BackgroundDecision {
  if (!i.enabled) return { run: false, reason: "disabled" };
  if (i.intervalMs <= 0) return { run: false, reason: "intervalOff" };
  if (!i.signedIn) return { run: false, reason: "signedOut" };
  if (authStillRejected(i.state, i.lastRefreshAt, i.now)) return { run: false, reason: "authRejected" };
  if (backingOff(i.state, i.now)) return { run: false, reason: "backoff" };
  if (!isDue(i.intervalMs, i.lastRefreshAt, i.now)) return { run: false, reason: "notDue" };
  if (!i.online) return { run: false, reason: "offline" };
  // Nobody at the machine (or the screen is locked): nothing to be fresh for.
  // The next check after they return catches up.
  if (i.idle === "idle" || i.idle === "locked") return { run: false, reason: "away" };
  return { run: true };
}

/**
 * When to wake up next (epoch ms), or `null` when only the fallback alarm and
 * the startup / back-from-away triggers should wake the background (turned off,
 * signed out, sign-in rejected). Never sooner than `minAlarmDelayMs`.
 */
export function nextCheckAt(i: BackgroundInputs, decision: BackgroundDecision): number | null {
  const { minAlarmDelayMs, alarmPeriodMinutes } = getConfig().refresh.background;
  const soonest = i.now + minAlarmDelayMs;
  const clamp = (t: number): number => Math.max(soonest, t);
  if (decision.run) return null; // the run's outcome decides (see afterRun)
  switch (decision.reason) {
    case "disabled":
    case "intervalOff":
    case "signedOut":
    case "authRejected":
      return null;
    case "backoff":
      return clamp(i.state.retryAfter);
    case "notDue":
      return clamp((i.lastRefreshAt ?? i.now) + backgroundIntervalMs(i.intervalMs));
    case "offline":
    case "away":
      // Look again a little later; "back online" / "back at the machine" may
      // also wake us sooner.
      return clamp(i.now + alarmPeriodMinutes * 60_000);
  }
}

/** How a background attempt ended. */
export type RunOutcome =
  | { type: "ran"; at: number }
  /** Another context held `REFRESH_LOCK` (a tab refreshing, loading older, rebuilding). */
  | { type: "busy" }
  /** Got the lock, but someone refreshed meanwhile (re-checked inside it). */
  | { type: "skipped" }
  /** The user signed out (or into another account) while it ran; nothing was kept. */
  | { type: "signedOut" }
  | { type: "failed"; kind: ErrorKind; retryAt: number | null };

/**
 * The state after an attempt and when to check next. Success resets the
 * back-off; a failure doubles it from `retryBaseMs` up to `retryMaxMs`, and
 * never comes back before a rate limit's reset; a rejected sign-in parks the
 * background until a refresh succeeds elsewhere (the tab's status bar offers
 * "Sign in again"). Offline/timeouts are ordinary failures.
 */
export function afterRun(
  state: BackgroundState,
  outcome: RunOutcome,
  now: number,
  intervalMs: number,
): { state: BackgroundState; next: number | null } {
  const { retryBaseMs, retryMaxMs, minAlarmDelayMs } = getConfig().refresh.background;
  const soonest = now + minAlarmDelayMs;
  switch (outcome.type) {
    case "ran":
      return {
        state: { ...INITIAL_STATE },
        next: Math.max(soonest, outcome.at + backgroundIntervalMs(intervalMs)),
      };
    case "busy":
    case "skipped":
      // The holder writes the timestamp when it's done; look again shortly
      // and the due check then waits for the next interval.
      return { state, next: soonest };
    case "signedOut":
      // Failures of the old account say nothing about the next one.
      return { state: { ...INITIAL_STATE }, next: null };
    case "failed": {
      if (outcome.kind === "auth") {
        return { state: { failures: state.failures + 1, retryAfter: 0, authRejectedAt: now }, next: null };
      }
      const failures = state.failures + 1;
      const backoff = Math.min(retryMaxMs, retryBaseMs * 2 ** (failures - 1));
      const retryAfter = Math.max(now + backoff, outcome.retryAt ?? 0);
      return { state: { ...state, failures, retryAfter }, next: Math.max(soonest, retryAfter) };
    }
  }
}

/**
 * Whether a back-off is still running. One further away than any back-off can
 * be was set while the clock was wrong and is ignored.
 */
function backingOff(state: BackgroundState, now: number): boolean {
  const { refresh, net } = getConfig();
  const longest = Math.max(refresh.background.retryMaxMs, net.rateLimit.maxBackoffMs);
  return now < state.retryAfter && state.retryAfter <= now + longest;
}

/** A rejected sign-in still stands unless a refresh succeeded after it (or its time is from a wrong clock). */
export function authStillRejected(
  state: BackgroundState,
  lastRefreshAt: number | null,
  now: number,
): boolean {
  if (state.authRejectedAt <= 0 || state.authRejectedAt > now) return false;
  return (lastRefreshAt ?? 0) <= state.authRejectedAt;
}
