/**
 * The app's typed error taxonomy. Everything thrown at the net / auth / API
 * boundary is (or is normalised by `toAppError` into) an `AppError` with a
 * `kind`, so callers branch on the kind — and the UI maps kinds to friendly,
 * localized text — instead of parsing or rendering raw `Error.message`s.
 *
 * Kinds:
 *  - `auth`        — the server rejected our credentials (HTTP 401/403): the
 *                    token was revoked or expired; the fix is signing in again.
 *  - `signIn`      — the sign-in flow itself couldn't finish (missing pending
 *                    state after the redirect, no token in the exchange answer).
 *  - `network`     — the request never got an HTTP answer (offline, DNS, TLS, CORS).
 *  - `timeout`     — no answer within the configured timeout.
 *  - `server`      — HTTP 5xx: the server is having trouble.
 *  - `rateLimited` — HTTP 429 or our own rate-limit gate is closed (`retryAt`).
 *  - `notFound`    — HTTP 404/410 (a deleted status, or not a Mastodon server).
 *  - `rejected`    — any other non-2xx answer.
 *  - `unknown`     — anything else (a bug, malformed JSON, …).
 */
export type ErrorKind =
  | "auth"
  | "signIn"
  | "network"
  | "timeout"
  | "server"
  | "rateLimited"
  | "notFound"
  | "rejected"
  | "unknown";

/** Base class of every typed failure. `message` is for logs, never for the UI. */
export class AppError extends Error {
  constructor(
    message: string,
    readonly kind: ErrorKind,
  ) {
    super(message);
    this.name = "AppError";
  }
}

/** A non-2xx response, surfaced as an error by an API wrapper. */
export class HttpError extends AppError {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message, kindForStatus(status));
    this.name = "HttpError";
  }
}

/**
 * Thrown by `NetFacade.api()` **without touching the network** while the host's
 * rate-limit window is closed (after a 429, or when `X-RateLimit-Remaining`
 * dropped to the configured reserve), and by `MastodonApi` for a 429 answer.
 * `retryAt` is when the window reopens (epoch ms).
 */
export class RateLimitedError extends AppError {
  constructor(
    readonly host: string,
    readonly retryAt: number,
  ) {
    super(`rate limited by ${host} until ${new Date(retryAt).toISOString()}`, "rateLimited");
    this.name = "RateLimitedError";
  }
}

/** The request got no HTTP answer at all: offline/DNS/TLS (`network`) or too slow (`timeout`). */
export class NetworkError extends AppError {
  constructor(message: string, kind: "network" | "timeout") {
    super(message, kind);
    this.name = "NetworkError";
  }
}

/** The error kind an HTTP status maps to. */
export function kindForStatus(status: number): ErrorKind {
  if (status === 401 || status === 403) return "auth";
  if (status === 404 || status === 410) return "notFound";
  if (status === 429) return "rateLimited";
  if (status >= 500) return "server";
  return "rejected";
}

/**
 * Normalise anything thrown into an `AppError`. Typed errors pass through; a
 * `fetch` network failure (`TypeError`) becomes `network`; an aborted/timed-out
 * request (`AbortError` / `TimeoutError` DOMException) becomes `timeout`;
 * everything else is `unknown`.
 */
export function toAppError(err: unknown): AppError {
  if (err instanceof AppError) return err;
  const name = (err as { name?: unknown } | null)?.name;
  const message = err instanceof Error ? err.message : String(err);
  if (name === "AbortError" || name === "TimeoutError") return new NetworkError(message, "timeout");
  if (err instanceof TypeError) return new NetworkError(message, "network");
  return new AppError(message, "unknown");
}

/** Whether an error means "the server is rate-limiting us — stop for now". */
export function isRateLimited(err: unknown): boolean {
  return err instanceof AppError && err.kind === "rateLimited";
}

/** When a rate-limited error says to retry (epoch ms), or null if it doesn't say. */
export function retryAtOf(err: unknown): number | null {
  return err instanceof RateLimitedError ? err.retryAt : null;
}

/** Whether an error means the resource is gone for good (deleted status). */
export function isGone(err: unknown): boolean {
  return err instanceof HttpError && (err.status === 404 || err.status === 410);
}
