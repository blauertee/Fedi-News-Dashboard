/**
 * Date and hour as the clocks at the weather's place show them. The provider's
 * own day boundaries keep one offset for the whole answer, so after a change to or
 * from daylight saving time they are an hour off; the time zone's name isn't. Pure.
 */

export interface LocalTime {
  /** "2026-12-26" — sorts and compares as text. */
  date: string;
  /** 0–23 */
  hour: number;
}

const formats = new Map<string, Intl.DateTimeFormat>();

/** `timeZone`: an IANA name; null: this device's own. */
export function localTime(at: number, timeZone: string | null): LocalTime {
  let f = formats.get(timeZone ?? "");
  if (!f) {
    f = new Intl.DateTimeFormat("en-GB-u-nu-latn", {
      ...(timeZone ? { timeZone } : {}),
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
    });
    formats.set(timeZone ?? "", f);
  }
  const p = Object.fromEntries(f.formatToParts(at).map(({ type, value }) => [type, value]));
  return { date: `${p["year"]}-${p["month"]}-${p["day"]}`, hour: Number(p["hour"]) };
}

export function isTimeZone(name: unknown): name is string {
  if (typeof name !== "string" || !name) return false;
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: name });
    return true;
  } catch {
    return false;
  }
}

/** Noon of a calendar date on this device's clock: what the page's own date formats turn back into that date. */
export function noonOf(date: string): number {
  const [year, month, day] = date.split("-").map(Number) as [number, number, number];
  return new Date(year, month - 1, day, 12).getTime();
}
