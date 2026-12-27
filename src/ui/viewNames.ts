import type { EditionPage } from "./editionPage.js";
import type { InnerViewId, ViewId } from "./frontPageModel.js";
import { format, getLocale, getStrings, plural } from "../lang/Strings.js";
import { countryName } from "../lang/countries.js";
import { nameIn, topicLabel } from "../topics/topicNames.js";

/**
 * What the views are called — the only place that reads `view.names`, `tabs`, `goTo` and `endOf`
 * (scripts/lang.test.mjs sees to that). The overview, the world, the region, the videos and the rest have words of the locale files.
 * The section of the user's own country is called by its name, which the browser knows in every
 * language, and "home news" as long as nobody knows which country that is. A subject is called what the
 * topic dictionary calls it. As nobody can say beforehand which names there will be, the sentences
 * around them need no article ("Weiter: Kultur").
 */

type Named = Pick<EditionPage, "country" | "names">;
let shown: Named = {};

/** The edition on screen: its country, and its own names for its sections. */
export function setViewsOf(page: Named): void {
  shown = page;
}

const inCountry = (text: string): string => {
  const { country } = shown;
  const name = country === undefined ? null : countryName(country, getLocale());
  // A code the browser has no name for comes back as it is.
  return format(text, { country: name === null || name === country ? getStrings().view.homeNews : name });
};
const word = (words: object, id: ViewId): string | undefined => (Object.hasOwn(words, id) ? inCountry((words as Record<string, string>)[id]!) : undefined);
const subject = (id: ViewId): string => nameIn(shown.names ?? {}, id) ?? topicLabel(id);

export const viewName = (id: ViewId): string => word(getStrings().view.names, id) ?? subject(id);
export const viewTab = (id: ViewId): string => word(getStrings().view.tabs, id) ?? subject(id);
/** The button that leads there. */
export const viewGoTo = (id: InnerViewId): string => word(getStrings().view.goTo, id) ?? format(getStrings().view.goTo.section, { section: viewName(id) });
/** The line behind which the rest of its stories wait. */
export const viewRest = (id: InnerViewId, count: number): string => {
  const { rest } = getStrings().view;
  return id === "more" ? plural(rest.more, count) : plural(rest.section, count, { section: viewName(id) });
};
/** What stands at its end. */
export const viewEnd = (id: InnerViewId): string => word(getStrings().view.endOf, id) ?? format(getStrings().view.endOf.section, { section: viewName(id) });
