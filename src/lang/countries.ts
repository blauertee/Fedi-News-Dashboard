import { getConfig } from "../config/Config.js";

/**
 * Countries by the browser's own data (`Intl`, from the Unicode CLDR): what they are called, and
 * which one a language says. No list of countries is kept here.
 */

/** What a country is called in `locale`; the code if the browser doesn't know. */
export function countryName(code: string, locale: string): string {
  try {
    return new Intl.DisplayNames([locale], { type: "region" }).of(code) ?? code;
  } catch {
    return code;
  }
}

/**
 * The country with this name in one of the app's languages ("Österreich", "Austria"), or null.
 * `Intl` calls retired codes by today's names, too — DD is "Deutschland", SU "Russland" —, so what is
 * found is turned into the code in use (DE, RU): the one addresses, places and the dictionary have.
 */
export function countryByName(name: string): string | null {
  const wanted = name.trim().toLowerCase();
  if (!wanted) return null;
  const names = getConfig().i18n.supportedLocales.map((l) => new Intl.DisplayNames([l], { type: "region", fallback: "none" }));
  const letters = Array.from({ length: 26 }, (_, i) => String.fromCharCode(65 + i));
  for (const a of letters) for (const b of letters) if (names.some((n) => n.of(a + b)?.toLowerCase() === wanted)) return new Intl.Locale(`und-${a}${b}`).region ?? a + b;
  return null;
}

const spoken = new Map<string, string | null>();

/** The language most people of a country speak ("AT" → de), a lower-case primary subtag; null if the browser doesn't know. */
export function languageOfCountry(code: string): string | null {
  if (!spoken.has(code)) {
    try {
      spoken.set(code, new Intl.Locale(`und-${code}`).maximize().language ?? null);
    } catch {
      spoken.set(code, null); // not a country
    }
  }
  return spoken.get(code)!;
}

/** The country of the first of these languages: the one it names (`de-AT`), else where it is mostly spoken (`de` → DE). */
export function countryOfLocale(tags: readonly string[]): string | null {
  for (const tag of tags) {
    try {
      const { region } = new Intl.Locale(tag).maximize();
      if (region && /^[A-Z]{2}$/.test(region)) return region;
    } catch {
      continue; // not a language tag
    }
  }
  return null;
}
