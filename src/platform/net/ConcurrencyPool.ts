/**
 * Runs at most `limit` async tasks at once. JS has no real threads, but network
 * I/O is async, so a small pool (~20-30 in-flight) is how the rel="me" sweep
 * stays fast without tripping the browser's per-host socket limits.
 */
export class ConcurrencyPool {
  private active = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(private readonly limit: number) {}

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.active >= this.limit) {
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
    this.active++;
    try {
      return await task();
    } finally {
      this.active--;
      this.waiters.shift()?.();
    }
  }
}
