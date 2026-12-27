import type { InnerViewId, ViewId } from "./frontPageModel.js";
import { format, getLocale, getStrings } from "../lang/Strings.js";
import { countryName } from "../lang/countries.js";

/**
 * What the views are called — the only place that reads `view.names`, `tabs`, `goTo` and `endOf`
 * (scripts/lang.test.mjs sees to that). All but one are words of the locale files; the section of
 * the user's own country is called by its name, which the browser knows in every language, and
 * "home news" as long as nobody knows which country that is.
 */

let country: string | null = null;

/** The country the edition on screen was made for (`EditionPage.country`). */
export function setViewCountry(code: string | null | undefined): void {
  country = code ?? null;
}

const named = (text: string): string => {
  const name = country === null ? null : countryName(country, getLocale());
  // A code the browser has no name for comes back as it is.
  return format(text, { country: name === null || name === country ? getStrings().view.homeNews : name });
};

export const viewName = (id: ViewId): string => named(getStrings().view.names[id]);
export const viewTab = (id: ViewId): string => named(getStrings().view.tabs[id]);
/** The button that leads there. */
export const viewGoTo = (id: InnerViewId): string => named(getStrings().view.goTo[id]);
/** What stands at its end. */
export const viewEnd = (id: InnerViewId): string => named(getStrings().view.endOf[id]);
