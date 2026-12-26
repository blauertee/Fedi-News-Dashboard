import type { InnerViewId, ViewId } from "./frontPageModel.js";
import { format, getLocale, getStrings } from "../lang/Strings.js";
import { countryName, countryOfLocale } from "../lang/countries.js";

/**
 * What the views are called. All but one are words of the locale files; the section of the
 * user's own country is called by its name, which the browser knows in every language.
 */

let country: string | null = null;

/** The country the edition on screen was made for (`EditionPage.country`). */
export function setViewCountry(code: string | null | undefined): void {
  country = code ?? null;
}

const named = (text: string): string => {
  if (!text.includes("{country}")) return text;
  const code = country ?? countryOfLocale([getLocale()]);
  return format(text, { country: code ? countryName(code, getLocale()) : "" });
};

export const viewName = (id: ViewId): string => named(getStrings().view.names[id]);
export const viewTab = (id: ViewId): string => named(getStrings().view.tabs[id]);
/** The button that leads there. */
export const viewGoTo = (id: InnerViewId): string => named(getStrings().view.goTo[id]);
/** What stands at its end. */
export const viewEnd = (id: InnerViewId): string => named(getStrings().view.endOf[id]);
