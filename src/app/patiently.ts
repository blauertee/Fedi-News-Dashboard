import type { AppError } from "../platform/net/NetErrors.js";

export interface Patience {
  /** Between two attempts (ms). */
  pauseMs: number;
  /** Attempts after the first. */
  retries: number;
  /** No attempt begins later than this (`now()`). */
  until: number;
  /** Asked before every further attempt: is there still anybody waiting? */
  goOn(): boolean;
  now?: () => number;
  wait?: (ms: number) => Promise<void>;
}

/**
 * Do something over the network for a page that waits for it (null: it worked), and
 * once more as long as there is no connection at all. A computer that wakes up shows
 * the page before it has a network again, and says it was online: those requests fail
 * at once, and a moment later the same one works. Any other failure — signed out, too
 * many requests, trouble on the server, no answer in time — is an answer: it stands.
 */
export async function patiently(attempt: () => Promise<AppError | null>, p: Patience): Promise<AppError | null> {
  const now = p.now ?? (() => performance.now());
  const wait = p.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  for (let left = p.retries; ; left--) {
    const error = await attempt();
    if (error?.kind !== "network" || left <= 0 || now() + p.pauseMs > p.until || !p.goOn()) return error;
    await wait(p.pauseMs);
    if (!p.goOn()) return error;
  }
}
