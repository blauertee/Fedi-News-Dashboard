import type { DayView, Moment } from "../startpage/weather/forecastView.js";
import type { Outlook } from "../startpage/weather/outlook.js";
import type { WeatherCondition } from "../startpage/weather/weather.js";
import { noonOf, localTime } from "../startpage/weather/localTime.js";
import { format, formatSpeed, formatTime, formatWeekday, getStrings } from "../lang/Strings.js";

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
