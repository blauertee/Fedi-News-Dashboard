import type { WeatherCondition } from "../startpage/weather/weather.js";
import { drawing } from "./icons.js";

/**
 * A symbol for every weather condition, drawn like the page's other symbols
 * (`ui/icons.ts`): lines in the text colour. Clouds, sun and moon get a faint tint,
 * so that a symbol holds together at a glance.
 */
const CLOUD = "M7 18A4 4 0 0 1 6.500 10.030A5.600 5.600 0 0 1 17 10.900A3.600 3.600 0 0 1 17.400 18z";
/** …with room below it. */
const CLOUD_UP = "M7 14.800A4 4 0 0 1 6.500 6.830A5.600 5.600 0 0 1 17 7.700A3.600 3.600 0 0 1 17.400 14.800z";
/** …with sun or moon behind it; and that with room below. */
const CLOUD_FRONT = "M9.500 19.500A3.400 3.400 0 0 1 9.100 12.700A4.800 4.800 0 0 1 18.100 13.400A3.050 3.050 0 0 1 18.400 19.500z";
const CLOUD_FRONT_UP = "M9.500 16.500A3.400 3.400 0 0 1 9.100 9.700A4.800 4.800 0 0 1 18.100 10.400A3.050 3.050 0 0 1 18.400 16.500z";
const SUN = "M12 7.800a4.200 4.200 0 1 0 0 8.400a4.200 4.200 0 1 0 0-8.400";
const MOON = "M19.500 14.400A8 8 0 1 1 9.600 4.500a6.400 6.400 0 0 0 9.900 9.900z";
const RAYS = "M12 2.800v1.700M12 19.500v1.700M2.800 12h1.700M19.500 12h1.700M5.500 5.500l1.200 1.200M17.300 17.300l1.200 1.200M5.500 18.500l1.200-1.200M17.300 6.700l1.200-1.200";
const TINTED: ReadonlySet<string> = new Set([CLOUD, CLOUD_UP, CLOUD_FRONT, CLOUD_FRONT_UP, SUN, MOON]);

const DAY: Record<WeatherCondition, readonly string[]> = {
  clear: [SUN, RAYS],
  partlyCloudy: ["M12.590 8.770A3.600 3.600 0 1 0 7.100 12.050M9 2.500v1.200M2.500 9h1.200M4.400 4.400l.85.85M13.600 4.400l-.85.85M4.400 13.600l.85-.85", CLOUD_FRONT],
  cloudy: [CLOUD],
  fog: [CLOUD_UP, "M5.500 18h11M8.500 21h10"],
  drizzle: [CLOUD_UP, "M8.200 17.800v.700M12 20v.700M15.800 17.800v.700"],
  rain: [CLOUD_UP, "M8.700 17.500l-1.200 3.200M12.700 17.500l-1.200 3.200M16.700 17.500l-1.200 3.200"],
  showers: ["M12.590 5.770A3.600 3.600 0 1 0 7.100 9.050M2.500 6h1.200M4.400 1.900l.700.700M13.600 1.900l-.700.700M4.400 10.600l.85-.85", CLOUD_FRONT_UP, "M11.700 19l-.900 2.500M16.100 19l-.900 2.500"],
  snow: [CLOUD_UP, "M8 17.200v3.600M6.400 18.100l3.200 1.800M9.600 18.100l-3.200 1.800M15.500 17.200v3.600M13.900 18.100l3.200 1.800M17.100 18.100l-3.200 1.800"],
  freezingRain: [CLOUD_UP, "M9 17.500l-1.200 3.200M15.300 17.200v3.600M13.700 18.100l3.200 1.800M16.900 18.100l-3.200 1.800"],
  thunderstorm: [CLOUD_UP, "M12.600 16.800l-2 2.900h3l-1.700 2.700"],
};
const NIGHT: Partial<Record<WeatherCondition, readonly string[]>> = {
  clear: [MOON],
  partlyCloudy: ["M6 11.900A4.900 4.900 0 0 1 8.300 3.200A4.300 4.300 0 0 0 12.900 8.300", CLOUD_FRONT],
  showers: ["M6 9.400A4.700 4.700 0 0 1 8.300 1.300A4.100 4.100 0 0 0 12.600 5.500", CLOUD_FRONT_UP, "M11.700 19l-.900 2.500M16.100 19l-.900 2.500"],
};

/** Decoration for the eye: whoever uses it writes the word beside it. */
export function weatherSymbol(condition: WeatherCondition, isDay = true): SVGSVGElement {
  return drawing((isDay ? undefined : NIGHT[condition]) ?? DAY[condition], "sky", (d) => (TINTED.has(d) ? "sky__body" : null));
}
