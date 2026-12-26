import type { ErrorKind } from "../platform/net/NetErrors.js";
import { getStrings, format, formatClock, type Strings } from "../lang/Strings.js";

/**
 * Turning app state into the words the user reads: error kinds into friendly
 * messages + the one action that helps. The decision (`errorView`) is pure and
 * unit-tested; `errorText` just looks the strings up.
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

/** HH:MM in the active locale. */
export function clockTime(at: number): string {
  return formatClock(at);
}
