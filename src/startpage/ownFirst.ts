import { countryOfLocale } from "../lang/countries.js";
import { browserLanguages, primarySubtag } from "../lang/locale.js";

/**
 * The places a search has found, the one called exactly so in the country of the user's language (`de-AT`,
 * else where it is mostly spoken) before its namesakes: Open-Meteo has the Bamberg in South Carolina
 * first. For the region and the weather alike.
 */
export function ownFirst<T>(found: readonly T[], { query, language }: { query: string; language: string }, of: (found: T) => { name: string; country: string }): T[] {
  const home = countryOfLocale([...browserLanguages().filter((l) => primarySubtag(l) === language), language]);
  const isOwn = (f: T): boolean => {
    const { name, country } = of(f);
    return country === home && name.toLowerCase() === query.trim().toLowerCase();
  };
  return [...found.filter(isOwn), ...found.filter((f) => !isOwn(f))];
}
