/** Whether an ISO 8601 timestamp is older than `ms` milliseconds (NaN → false). */
export function isOlderThan(iso: string, ms: number, now = Date.now()): boolean {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? false : now - t > ms;
}
