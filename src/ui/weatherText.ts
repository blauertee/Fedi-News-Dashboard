import type { DayView, Moment } from "../startpage/weather/forecastView.js";
import type { Outlook } from "../startpage/weather/outlook.js";
import type { WeatherCondition, WeatherGlance } from "../startpage/weather/weather.js";
import { noonOf, localTime } from "../startpage/weather/localTime.js";
import { format, formatDegrees, formatSpeed, formatTime, formatWeekday, getStrings } from "../lang/Strings.js";

/** The weather view in words. */

export function conditionWord(condition: WeatherCondition, isDay = true): string {
  const s = getStrings().weather.condition;
  return condition === "clear" && !isDay ? s.clearNight : s[condition];
}

export function partName({ part, tomorrow }: Moment): string {
  const s = getStrings().weather;
  return (tomorrow ? s.partTomorrow : s.part)[part];
}

export function dayName({ name, at }: DayView): string {
  return name ? getStrings().weather[name] : formatWeekday(at);
}

/** The glance: what it is like now — without an hour that covers now, today's highest — and tomorrow. */
export function glanceText({ placeName: place, now, today, tomorrow }: WeatherGlance): { condition: WeatherCondition; isDay: boolean; degrees: string; now: string; next: string | null; summary: string } {
  const s = getStrings().top;
  const { temperature, condition, isDay } = now ?? { ...today, temperature: today.max, isDay: true };
  const degrees = formatDegrees(temperature);
  const text = format(s.weatherNow, { place, temperature: degrees });
  const next = tomorrow ? format(s.weatherTomorrow, { temperature: formatDegrees(tomorrow.max) }) : null;
  return { condition, isDay, degrees, now: text, next, summary: next ? `${text} · ${next}` : text };
}

/** When the forecast was fetched — by this device's clock, like the times elsewhere on the page. */
export function asOf(fetchedAt: number, now: number): string {
  const s = getStrings().weather;
  const time = formatTime(fetchedAt);
  const { date } = localTime(fetchedAt, null);
  return date === localTime(now, null).date ? format(s.asOf, { time }) : format(s.asOfDay, { time, weekday: formatWeekday(noonOf(date)) });
}

export function outlookText(o: Outlook): string {
  const s = getStrings().weather;
  const at = ({ part, tomorrow }: Moment): string => (tomorrow ? s.whenTomorrow : s.when)[part];
  switch (o.kind) {
    case "gusts":
      return format(s.outlook.gusts, { when: at(o.when), speed: formatSpeed(o.speed) });
    case "colder":
    case "warmer":
      return o.day.name === "tomorrow" ? s.outlook[`${o.kind}Tomorrow`] : format(s.outlook[o.kind], { weekday: formatWeekday(o.day.at) });
    case "staysRainy":
    case "staysSnowy":
    case "staysDry":
      return s.outlook[o.kind];
    default:
      return format(s.outlook[o.kind], { when: at(o.when) });
  }
}
