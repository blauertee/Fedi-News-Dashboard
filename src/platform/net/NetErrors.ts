/**
 * Typed failures callers branch on (instead of parsing messages): an HTTP
 * status the server returned, and a request the facade refused to send because
 * the host's rate-limit window is closed.
 */

/** A non-2xx response, surfaced as an error by an API wrapper. */
export class HttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

/**
 * Thrown by `NetFacade.api()` **without touching the network** while the host's
 * rate-limit window is closed (after a 429, or when `X-RateLimit-Remaining`
 * dropped to the configured reserve). `retryAt` is when the window reopens.
 */
export class RateLimitedError extends Error {
  constructor(
    readonly host: string,
    readonly retryAt: number,
  ) {
    super(`rate limited by ${host} until ${new Date(retryAt).toISOString()}`);
    this.name = "RateLimitedError";
  }
}

/** Whether an error means "the server is rate-limiting us — stop for now". */
export function isRateLimited(err: unknown): boolean {
  return err instanceof RateLimitedError || (err instanceof HttpError && err.status === 429);
}

/** Whether an error means the resource is gone for good (deleted status). */
export function isGone(err: unknown): boolean {
  return err instanceof HttpError && (err.status === 404 || err.status === 410);
}
