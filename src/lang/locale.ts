/**
 * Choosing the UI locale. Pure functions (no DOM, storage or config imports) so
 * they're unit-tested from Node: `main.ts` feeds them the stored choice,
 * `browserLanguages()` and the `i18n` config slice.
 */

/** The user's stored language choice: follow the browser, or a fixed locale tag. */
export type LocaleChoice = "auto" | string;

/** The automatic choice — the default until the user picks a language. */
export const AUTO_LOCALE: LocaleChoice = "auto";

/** The primary language subtag, lower-cased: `de-AT` → `de`. */
export function primarySubtag(tag: string): string {
  return tag.split(/[-_]/)[0]!.toLowerCase();
}

/**
 * The first supported locale matching the browser's preferred languages, or
 * null. Each preferred language is tried in order — an exact tag match first,
 * then its primary subtag (`de-AT` → the first supported `de-*`) — so a user who
 * prefers Austrian German over English gets German, not English.
 */
export function matchLocale(preferred: readonly string[], supported: readonly string[]): string | null {
  for (const want of preferred) {
    if (!want) continue;
    const exact = supported.find((s) => s.toLowerCase() === want.toLowerCase().replace("_", "-"));
    if (exact) return exact;
    const primary = primarySubtag(want);
    const sameLanguage = supported.find((s) => primarySubtag(s) === primary);
    if (sameLanguage) return sameLanguage;
  }
  return null;
}

/**
 * The locale to load: the stored choice if it names a supported locale, else
 * the best match for the browser's languages, else the configured default.
 */
export function resolveLocale(
  choice: LocaleChoice | null,
  preferred: readonly string[],
  i18n: { supportedLocales: readonly string[]; defaultLocale: string },
): string {
  if (choice && choice !== AUTO_LOCALE && i18n.supportedLocales.includes(choice)) return choice;
  return matchLocale(preferred, i18n.supportedLocales) ?? i18n.defaultLocale;
}

/** The browser's preferred languages, most preferred first (empty outside a browser). */
export function browserLanguages(): readonly string[] {
  const nav = (globalThis as { navigator?: Navigator }).navigator;
  if (!nav) return [];
  return nav.languages?.length ? nav.languages : [nav.language].filter(Boolean);
}
