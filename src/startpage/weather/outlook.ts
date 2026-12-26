import { getConfig } from "../../config/Config.js";
import type { DayView, Moment, PartView } from "./forecastView.js";
import { isLikely, isWet, shownChance, type WeatherHour } from "./weather.js";

/**
 * The one sentence of the weather view, as a statement without words
 * (`ui/weatherText.ts` has them): the first of these rules that applies, what
 * matters most outside the door first. Every threshold is in
 * `startPage.weather.outlook`. This is a reading of the forecast, not an official
 * warning — those the provider doesn't have. Pure.
 */
export type Outlook =
  | { kind: "freezingRain" | "thunderstorm" | "rain" | "snow" | "rainEnds" | "snowEnds" | "frost"; when: Moment }
  /** `speed` in km/h */
  | { kind: "gusts"; when: Moment; speed: number }
  | { kind: "staysRainy" | "staysSnowy" | "staysDry" }
  | { kind: "colder" | "warmer"; day: DayView };

export function outlookOf(now: WeatherHour | null, parts: readonly PartView[], days: readonly DayView[]): Outlook | null {
  const c = getConfig().startPage.weather.outlook;
  const first = (test: (p: PartView) => boolean): Moment | null => {
    const p = parts.find(test);
    return p ? { part: p.part, tomorrow: p.tomorrow } : null;
  };

  for (const kind of ["freezingRain", "thunderstorm"] as const) {
    const when = first((p) => p.condition === kind);
    if (when) return { kind, when };
  }
  const strongest = Math.max(...parts.map((p) => p.gusts ?? 0));
  const stormy = strongest >= c.gustsFrom ? parts.find((p) => p.gusts === strongest) : null;
  if (stormy) return { kind: "gusts", when: { part: stormy.part, tomorrow: stormy.tomorrow }, speed: Math.round(stormy.gusts! / c.gustsStep) * c.gustsStep };

  if (now && isWet(now.condition)) {
    const snows = now.condition === "snow";
    // The part that is running has begun wet: only a later one can bring the end.
    const dry = parts.slice(1).find((p) => !isWet(p.condition) && p.precipitation !== null && p.precipitation < c.endsBelow);
    if (dry) return { kind: snows ? "snowEnds" : "rainEnds", when: { part: dry.part, tomorrow: dry.tomorrow } };
    return parts[1] && isWet(parts[1].condition) ? { kind: snows ? "staysSnowy" : "staysRainy" } : null;
  }
  const wet = parts.find((p) => isLikely(p.precipitation));
  if (wet) return { kind: wet.condition === "snow" ? "snow" : "rain", when: { part: wet.part, tomorrow: wet.tomorrow } };

  // Already below zero: that is no news.
  const frost = now && now.temperature > c.frostUpTo ? first((p) => p.temperature <= c.frostUpTo) : null;
  if (frost) return { kind: "frost", when: frost };

  const turn = turnOf(days, c.turnDegrees, c.turnDays);
  if (turn) return turn;
  // As dry as the view itself looks: no chance of rain shown, no symbol with drops.
  const dry = parts.length > 1 && parts.every((p) => p.precipitation !== null && shownChance(p.precipitation) === null && !isWet(p.condition));
  return dry ? { kind: "staysDry" } : null;
}

/** The coming day that differs most from today's high, if by enough. */
function turnOf(days: readonly DayView[], degrees: number, within: number): Outlook | null {
  const [today, ...coming] = days;
  if (!today) return null;
  let most: DayView | null = null;
  for (const d of coming.slice(0, within)) {
    if (Math.abs(d.max - today.max) >= degrees && Math.abs(d.max - today.max) > Math.abs((most?.max ?? today.max) - today.max)) most = d;
  }
  return most && { kind: most.max < today.max ? "colder" : "warmer", day: most };
}
