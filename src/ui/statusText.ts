import type { ErrorKind } from "../platform/net/NetErrors.js";
import { getStrings, format, formatClock, formatRelative, type Strings } from "../lang/Strings.js";

/**
 * Turning app state into the words the user reads: error kinds into friendly
 * messages + the one action that helps, and the last refresh time into
 * "Updated 5 minutes ago" (via `Intl.RelativeTimeFormat` in the active locale). The decisions (`errorView`, `updatedAgo`) are pure
 * and unit-tested; the `*Text` helpers just look the strings up.
 */

/** What a failure offers: sign in again, try again, or nothing (wait). */
export type ErrorAction = "signIn" | "retry" | null;

/** How a failure of `kind` is presented. `offline` is the browser's own state. */
export function errorView(kind: ErrorKind | "offline"): {
  message: keyof Strings["errors"];
  action: ErrorAction;
} {
  switch (kind) {
    case "auth":
      return { message: "auth", action: "signIn" };
    case "signIn":
      return { message: "signIn", action: "signIn" };
    case "rateLimited":
      // The gate reopens by itself; a button would only fail again.
      return { message: "rateLimited", action: null };
    case "offline":
      // Coming back online retries on its own.
      return { message: "offline", action: null };
    case "network":
    case "timeout":
    case "server":
    case "notFound":
    case "rejected":
    case "unknown":
      return { message: kind, action: "retry" };
  }
}

/** The localized message for a failure (`{instance}` / `{time}` filled in). */
export function errorText(
  kind: ErrorKind | "offline",
  ctx: { instance: string; retryAt?: number | null },
): { text: string; action: ErrorAction } {
  const view = errorView(kind);
  const time = ctx.retryAt ? clockTime(ctx.retryAt) : "";
  return {
    text: format(getStrings().errors[view.message], { instance: ctx.instance, time }),
    action: view.action,
  };
}

/** The label of an error action's button. */
export function actionLabel(action: Exclude<ErrorAction, null>): string {
  const s = getStrings().errors;
  return action === "signIn" ? s.signInAgain : s.tryAgain;
}

export type AgoUnit = "never" | "justNow" | "minute" | "hour" | "day";

/** Coarse "how long ago" for the header — minutes, then hours, then days. */
export function updatedAgo(at: number | null, now: number): { unit: AgoUnit; count: number } {
  if (at === null) return { unit: "never", count: 0 };
  const minutes = Math.floor(Math.max(0, now - at) / 60_000);
  if (minutes < 1) return { unit: "justNow", count: 0 };
  if (minutes < 60) return { unit: "minute", count: minutes };
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return { unit: "hour", count: hours };
  return { unit: "day", count: Math.floor(hours / 24) };
}

/** "Updated 5 minutes ago" / "Aktualisiert vor 5 Minuten" etc., in the active locale. */
export function updatedText(at: number | null, now: number): string {
  const s = getStrings().status;
  const { unit, count } = updatedAgo(at, now);
  if (unit === "never") return s.updatedNever;
  if (unit === "justNow") return s.updatedJustNow;
  return format(s.updatedAgo, { ago: formatRelative(-count, unit) });
}

/** HH:MM in the active locale. */
export function clockTime(at: number): string {
  return formatClock(at);
}
