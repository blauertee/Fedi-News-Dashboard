import type { ErrorKind } from "../platform/net/NetErrors.js";
import { getConfig } from "../config/Config.js";
import { format, formatDate, formatHour, formatWeekday, getStrings, type Strings } from "../lang/Strings.js";
import { daypartOf, daypartStart, editionDay } from "./editionLogic.js";
import { errorText, type ErrorAction } from "./statusText.js";

/**
 * The state of the page in words for the person *reading* it — not for whoever
 * maintains it. Says what it means for them ("no new stories since yesterday
 * 5 PM"), whom to ask, and nothing they could do wrong. The technical message
 * and its action ("Sign in again") stay available behind it (`technical`) for
 * the helper. `plainSituation` decides (pure); `plainStatus` finds the words.
 */

export interface PlainStatusInput {
  /** The last refresh's failure, or null. */
  error: ErrorKind | null;
  /** When `error` is "rateLimited": when it ends (epoch ms). */
  retryAt?: number | null;
  /** `navigator.onLine === false`. */
  offline: boolean;
  signedIn: boolean;
  /** The last successful refresh by any tab or the background (epoch ms), or null. */
  lastRefreshAt: number | null;
  /**
   * When the edition on screen was composed (`Edition.composedAt`) — what the
   * offline message names, in the words its own heading uses. Without editions
   * the last refresh has to do.
   */
  editionAt?: number | null;
  now: number;
  /** `StartPagePrefs.helperName()`; "" = none given. */
  helperName: string;
  /** The server's name, for the technical message. */
  instance: string;
  /** The user has just asked for news: then even a short hiccup needs an answer. */
  asked?: boolean;
}

/**
 * - `fine`     — nothing to say (also: a hiccup too short to matter)
 * - `offline`  — no internet connection
 * - `waiting`  — nothing new for a while, but it will sort itself out
 * - `askHelper` — someone has to do something, and it isn't the reader
 */
export type PlainSituation = "fine" | "offline" | "waiting" | "askHelper";

export interface PlainStatus {
  situation: Exclude<PlainSituation, "fine">;
  text: string;
  /** For the helper: what is technically wrong and the button that fixes it. */
  technical: { text: string; action: ErrorAction };
}

export function plainSituation(s: Omit<PlainStatusInput, "helperName" | "instance">): PlainSituation {
  // Without a connection nothing else can be judged — or fixed.
  if (s.offline) return "offline";
  if (!s.signedIn || s.error === "auth" || s.error === "signIn") return "askHelper";
  if (s.error === null) return "fine";
  const { quietMs, askHelperAfterMs } = getConfig().startPage.plainStatus;
  // A time from the future (a corrected clock) says nothing: treat as just now.
  const age = s.lastRefreshAt === null ? Infinity : Math.max(0, s.now - s.lastRefreshAt);
  if (age >= askHelperAfterMs) return "askHelper";
  return age < quietMs && !s.asked ? "fine" : "waiting";
}

/** The message to show, or null when there is nothing the reader needs to know. */
export function plainStatus(input: PlainStatusInput): PlainStatus | null {
  const situation = plainSituation(input);
  if (situation === "fine") return null;
  const s = getStrings().startPage.status;
  const kind = situation === "offline" ? "offline" : !input.signedIn ? "signIn" : (input.error ?? "unknown");
  const technical = errorText(kind, { instance: input.instance, retryAt: input.retryAt ?? null });
  return { situation, text: plainText(situation, input, s), technical };
}

function plainText(situation: Exclude<PlainSituation, "fine">, input: PlainStatusInput, s: Strings["startPage"]["status"]): string {
  const { lastRefreshAt: last, editionAt, now, helperName } = input;
  if (situation === "offline") {
    if (editionAt != null) return format(s.offline, { edition: printedPhrase(editionAt, now) });
    return last === null ? s.offlineNothing : format(s.offline, { edition: editionPhrase(last, now) });
  }
  const what = last === null ? s.nothingNew : format(s.nothingNewSince, { since: sincePhrase(last, now) });
  if (situation === "waiting") return `${what} ${s.waiting}`;
  return `${what} ${whomToAsk(helperName)}`;
}

/** "Bitte sagen Sie Anna Bescheid." */
export function whomToAsk(helperName: string): string {
  const s = getStrings().startPage.status;
  return helperName ? format(s.askHelper, { helper: helperName }) : s.askSomeone;
}

/** Calendar days between two moments, on this device's clock. */
function daysBetween(then: number, now: number): number {
  const midnight = (t: number): number => new Date(t).setHours(0, 0, 0, 0);
  // Rounded: a day is 23 or 25 hours long when the clocks change.
  return Math.max(0, Math.round((midnight(now) - midnight(then)) / (24 * 60 * 60 * 1000)));
}

/** "gestern 17 Uhr", "heute 9 Uhr", "Montag 17 Uhr", "dem 3. Dezember" — the hour is close enough. */
export function sincePhrase(at: number, now: number): string {
  const s = getStrings().startPage.status;
  const days = daysBetween(at, now);
  const hour = formatHour(at);
  if (days === 0) return format(s.sinceToday, { hour });
  if (days === 1) return format(s.sinceYesterday, { hour });
  if (days < 7) return format(s.sinceWeekday, { weekday: formatWeekday(at), hour });
  return format(s.sinceDate, { date: formatDate(at) });
}

type DayPart = "night" | "morning" | "midday" | "afternoon" | "evening";

/** In the order of `startPage.plainStatus.dayPartHours`; before the first of them it is night. */
const DAY_PARTS: readonly DayPart[] = ["morning", "midday", "afternoon", "evening"];

/** The part of the day people would name for an hour. */
export function dayPart(hour: number): DayPart {
  const { dayPartHours } = getConfig().startPage.plainStatus;
  return DAY_PARTS[dayPartHours.filter((h) => h <= hour).length - 1] ?? "night";
}

/** The same for an edition: its own day and part of the day, as `editionLogic` has them. */
function printedPhrase(composedAt: number, now: number): string {
  const s = getStrings().startPage.status;
  const day = editionDay(composedAt, now);
  if (day === "today") return s.editionToday[daypartOf(composedAt)];
  if (day === "yesterday") return s.editionYesterday[daypartOf(composedAt)];
  return editionPhrase(Math.max(daypartStart(composedAt), 0), now);
}

/** "die Ausgabe von gestern Abend" — which news the reader is looking at. */
export function editionPhrase(at: number, now: number): string {
  const s = getStrings().startPage.status;
  const days = daysBetween(at, now);
  const part = dayPart(new Date(at).getHours());
  if (days === 0) return s.editionToday[part];
  if (days === 1) return s.editionYesterday[part];
  if (days < 7) return format(s.editionWeekday, { weekday: formatWeekday(at) });
  return format(s.editionDate, { date: formatDate(at) });
}
