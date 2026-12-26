import type { NetResponse } from "./NetBackend.js";
import { RateLimitedError } from "./NetErrors.js";
import { getConfig } from "../../config/Config.js";
import { createLogger } from "../../util/log.js";

const log = createLogger("ratelimit");

interface HostState {
  /** Epoch ms before which no request to this host is sent. */
  blockedUntil: number;
  /** Consecutive 429s without a reset hint — drives the exponential backoff. */
  strikes: number;
}

/**
 * The one place rate limits are honoured. Mastodon answers every API call with
 * `X-RateLimit-Limit/-Remaining/-Reset` (exposed to CORS callers) and a 429 once
 * the window (300 req / 5 min by default) is spent. Per host, the gate:
 *
 *  - closes until `X-RateLimit-Reset` once `Remaining` falls to the configured
 *    reserve (`net.rateLimit.minRemaining`) — so a background refresh leaves the
 *    user headroom for interactive calls instead of draining the window;
 *  - closes on a 429 until `X-RateLimit-Reset`, else `Retry-After`, else an
 *    exponential backoff (`defaultBackoffMs`·2ⁿ, capped at `maxBackoffMs`).
 *
 * The reset is a time on the *server's* clock, and home PCs' clocks can be far
 * off: it is corrected by the response's `Date` where that header is readable
 * (extension, native). A reset that still lies in the past says nothing — the
 * backoff applies instead of no pause at all — and no answer closes the gate
 * for longer than `maxBackoffMs`, so a wrong clock can't lock the user out.
 *
 * While closed, `assertOpen` throws `RateLimitedError` immediately (fail fast,
 * no network), so a refresh tick stops spending requests instead of queueing
 * them; the next tick tries again after the window reopens.
 */
export class RateLimitGate {
  private readonly hosts = new Map<string, HostState>();

  constructor(private readonly now: () => number = Date.now) {}

  /** Throw `RateLimitedError` if the host's window is closed. */
  assertOpen(host: string): void {
    const state = this.hosts.get(host);
    if (state && state.blockedUntil > this.now()) {
      throw new RateLimitedError(host, state.blockedUntil);
    }
  }

  /** When the host's window reopens (0 = open now). */
  blockedUntil(host: string): number {
    const until = this.hosts.get(host)?.blockedUntil ?? 0;
    return until > this.now() ? until : 0;
  }

  /** When to come back after a 429: as `blockedUntil`, and now by the gate's own clock if nothing is known. */
  retryAt(host: string): number {
    return this.blockedUntil(host) || this.now();
  }

  /** Fold a response's status + rate-limit headers into the host's state. */
  observe(host: string, res: Pick<NetResponse, "status" | "headers">): void {
    const { minRemaining, defaultBackoffMs, maxBackoffMs } = getConfig().net.rateLimit;
    const now = this.now();
    const state = this.hosts.get(host) ?? { blockedUntil: 0, strikes: 0 };
    const serverNow = Date.parse(res.headers["date"] ?? "");
    const skew = Number.isFinite(serverNow) ? now - serverNow : 0;
    const usable = (at: number | null): number | null =>
      at !== null && at > now ? Math.min(at, now + maxBackoffMs) : null;
    const reset = usable(parseReset(res.headers["x-ratelimit-reset"], now, skew));

    if (res.status === 429) {
      state.strikes += 1;
      const retryAfter = usable(parseRetryAfter(res.headers["retry-after"], now, skew));
      const backoff = Math.min(maxBackoffMs, defaultBackoffMs * 2 ** (state.strikes - 1));
      state.blockedUntil = Math.max(state.blockedUntil, reset ?? retryAfter ?? now + backoff);
      log.warn("rate limited (429); pausing requests", {
        host,
        until: new Date(state.blockedUntil).toISOString(),
      });
    } else {
      state.strikes = 0;
      const remaining = Number(res.headers["x-ratelimit-remaining"]);
      if (Number.isFinite(remaining) && remaining <= minRemaining && reset !== null) {
        state.blockedUntil = Math.max(state.blockedUntil, reset);
        log.warn("rate-limit reserve reached; pausing requests", {
          host,
          remaining,
          until: new Date(reset).toISOString(),
        });
      }
    }
    this.hosts.set(host, state);
  }
}

/**
 * `X-RateLimit-Reset`: Mastodon sends an ISO 8601 timestamp; tolerate epoch
 * (milli)seconds / delta seconds. Numbers are recognised first: `Date.parse`
 * would read "60" as the year 1960. `skew` moves a server time to our clock.
 */
function parseReset(value: string | undefined, now: number, skew: number): number | null {
  if (!value) return null;
  const n = Number(value);
  if (Number.isFinite(n)) {
    if (n > 1e12) return n + skew; // epoch milliseconds
    if (n > 1e9) return n * 1000 + skew; // epoch seconds
    return now + n * 1000; // seconds from now
  }
  const iso = Date.parse(value);
  return Number.isFinite(iso) ? iso + skew : null;
}

/** `Retry-After`: delta seconds or an HTTP date. */
function parseRetryAfter(value: string | undefined, now: number, skew: number): number | null {
  if (!value) return null;
  const n = Number(value);
  if (Number.isFinite(n)) return now + n * 1000;
  const date = Date.parse(value);
  return Number.isFinite(date) ? date + skew : null;
}
