const DAY_MS = 24 * 60 * 60 * 1000;

/** The local calendar day of a time, as a number that counts days. */
export function dayOf(at: number): number {
  const d = new Date(at);
  return Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY_MS);
}
