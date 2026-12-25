import type { WeatherCondition } from "../startpage/weather/weather.js";

/** The built-in symbol for a condition — text, so nothing is ever loaded for it. */
const SYMBOLS: Record<WeatherCondition, string> = {
  clear: "☀️",
  partlyCloudy: "⛅",
  cloudy: "☁️",
  fog: "🌫️",
  drizzle: "🌦️",
  rain: "🌧️",
  sleet: "🌧️",
  snow: "🌨️",
  showers: "🌦️",
  thunderstorm: "⛈️",
};

/** The symbol for `condition`; a clear or half-clear night shows the moon. */
export function weatherSymbol(condition: WeatherCondition, isDay = true): string {
  if (!isDay && (condition === "clear" || condition === "partlyCloudy")) return "🌙";
  return SYMBOLS[condition];
}
