import { AUTO_LOCALE, primarySubtag, type LocaleChoice } from "../lang/locale.js";
import { getStrings, format } from "../lang/Strings.js";
import { escapeHtml } from "../util/url.js";

/** What a language select shows: the stored choice and what "Automatic" gives today. */
export interface LanguagePickerState {
  /** The stored choice ("auto" or a supported tag). */
  choice: LocaleChoice;
  /** The locale "auto" resolves to right now (named in the Automatic option). */
  autoLocale: string;
  /** `i18n.supportedLocales`. */
  supported: readonly string[];
}

/**
 * A language's name in that language ("Deutsch", "English"), from
 * `Intl.DisplayNames` — so a user can find their own language whatever the page
 * is currently in, and no locale file has to know every other language's name.
 * The region is added only when two supported locales share a language.
 */
export function languageName(tag: string, supported: readonly string[]): string {
  const primary = primarySubtag(tag);
  const shared = supported.filter((s) => primarySubtag(s) === primary).length > 1;
  try {
    const name = new Intl.DisplayNames([tag], { type: "language" }).of(shared ? tag : primary);
    if (name) return name.charAt(0).toLocaleUpperCase(tag) + name.slice(1);
  } catch {
    // No Intl.DisplayNames (very old engine): fall through to the tag.
  }
  return tag;
}

/** The same select as an element, for views built with the DOM. */
export function languageSelect(id: string, className: string, state: LanguagePickerState): HTMLSelectElement {
  const holder = document.createElement("template");
  holder.innerHTML = languageSelectHtml(id, className, state);
  return holder.content.firstElementChild as HTMLSelectElement;
}

/**
 * The `<select>` used on the login screen and in Settings: "Automatic
 * (<language>)" first, then every supported locale under its own name, sorted
 * by that name. Each option carries its locale as `lang` so screen readers
 * pronounce it right.
 */
export function languageSelectHtml(id: string, className: string, state: LanguagePickerState): string {
  const s = getStrings().language;
  const auto = format(s.auto, { language: languageName(state.autoLocale, state.supported) });
  const option = (value: string, label: string, lang?: string): string =>
    `<option value="${escapeHtml(value)}"${lang ? ` lang="${escapeHtml(lang)}"` : ""}${
      value === state.choice ? " selected" : ""
    }>${escapeHtml(label)}</option>`;
  const named = state.supported
    .map((tag) => ({ tag, name: languageName(tag, state.supported) }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const options = [option(AUTO_LOCALE, auto), ...named.map(({ tag, name }) => option(tag, name, tag))];
  return `<select id="${escapeHtml(id)}" class="${escapeHtml(className)}">${options.join("")}</select>`;
}
