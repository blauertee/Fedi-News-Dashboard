import { NetworkError } from "../net/NetErrors.js";

/**
 * Run `fn` with a backstop deadline — the guard every refresh-lock holder runs
 * under, so one hung run can't hold `REFRESH_LOCK` (and every other tab's
 * refresh) forever.
 *
 * Past `ms` the returned promise rejects with a `timeout` `NetworkError` and
 * `signal` is aborted. JavaScript can't kill the abandoned work, so `fn` must
 * check `signal.aborted` (or call `throwIfAborted`) before any write that only
 * the lock holder may make — the wall cache, the delta cursor, the shared
 * timestamp — since by then another context may hold the lock.
 */
export async function withDeadline<T>(
  ms: number,
  fn: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new NetworkError(`run exceeded its ${ms} ms deadline`, "timeout"));
    }, ms);
  });
  const work = fn(controller.signal);
  // If the deadline wins, the abandoned run may still reject later — expected.
  work.catch(() => undefined);
  try {
    return await Promise.race([work, deadline]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Throw if the run was abandoned (see `withDeadline`). */
export function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new NetworkError("run abandoned after its deadline", "timeout");
}
