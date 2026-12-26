import { getConfig } from "../config/Config.js";
import { format, formatList, getLocale, getStrings, plural } from "../lang/Strings.js";
import { primarySubtag } from "../lang/locale.js";
import { button, el } from "./dom.js";
import { checkList, choice, setChoice, settingRow } from "./formParts.js";

/** A story of the news as the language setting looks at it. */
export interface LanguageStory {
  title: string;
  outlet: string;
  /** Primary subtag; null when it couldn't be determined. */
  lang: string | null;
}

export interface LanguageValues {
  /** The languages stories may be in, in the order they were chosen; null: all. */
  allowed: string[] | null;
  /** The stories in the news now, whatever their language. */
  stories: readonly LanguageStory[];
}

export interface LanguageActions {
  /** Null: all. Applied when the settings close. */
  onLanguages(allowed: string[] | null): Promise<void>;
}

/** What a choice of languages looks like in a word: "Alle Sprachen", "Deutsch und Englisch". */
export function languagesText(allowed: readonly string[] | null): string {
  return allowed ? formatList(allowed.map(nameOfLanguage)) : getStrings().settings.languagesAll;
}

/** The language the page itself is in: what is suggested first. */
export function pageLanguage(): string {
  return primarySubtag(getLocale());
}

/** Its name in the page's language, from the browser: no locale file has to know them all. */
export function nameOfLanguage(tag: string): string {
  const locale = getLocale();
  try {
    const name = new Intl.DisplayNames([locale], { type: "language" }).of(tag);
    if (name) return name.charAt(0).toLocaleUpperCase(locale) + name.slice(1);
  } catch {
    // No such API, or no such language: the tag will do.
  }
  return tag;
}

/**
 * All languages, or only those ticked — at least one. Offered are the page's own, the
 * chosen ones, those in the news (the most frequent first), then some common ones.
 */
export function languageForm(prefix: string, v: LanguageValues, change: (allowed: string[] | null) => void): HTMLElement {
  const s = getStrings().settings;
  const counts = new Map<string, number>();
  for (const { lang } of v.stories) if (lang) counts.set(lang, (counts.get(lang) ?? 0) + 1);
  const inNews = [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([lang]) => lang);
  const offered = [...new Set([pageLanguage(), ...(v.allowed ?? []), ...inNews, ...getConfig().ui.settings.languages])].map((id) => ({
    id,
    name: nameOfLanguage(id),
    ...(counts.has(id) ? { note: plural(s.languageCount, counts.get(id)!) } : {}),
  }));

  let ticked = v.allowed ?? [pageLanguage()];
  const list = checkList(offered, ticked, Infinity, (ids) => {
    ticked = ids;
    change(ids);
  }, 1);
  list.hidden = v.allowed === null;
  const which = choice<"all" | "some">(`${prefix}-languages`, s.languages, [["all", s.languagesAll], ["some", s.languagesSome]], (value) => {
    list.hidden = value === "all";
    change(value === "all" ? null : ticked);
  });
  setChoice(which, v.allowed ? "some" : "all");
  which.firstElementChild!.classList.add("vh"); // the window's or the step's heading says the same
  const box = el("div", "languages");
  box.append(which, list);
  return box;
}

/**
 * The setting among the others: what is chosen, the way to change it, and how many
 * stories that hides at the moment. `openWindow` shows a window with a title and a content.
 */
export function languageRow(v: LanguageValues, actions: LanguageActions, openWindow: (title: string, content: HTMLElement[]) => void, saved: () => void): HTMLElement {
  const s = getStrings();
  const value = el("p", "set__value");
  const hidden = el("p", "hint languages__hidden");
  const choose = button("btn btn--soft", s.settings.choose, () => {
    openWindow(s.settings.languages, [
      el("p", "hint", s.settings.languagesWhen),
      languageForm("settings", v, (allowed) => {
        v.allowed = allowed;
        sync();
        void actions.onLanguages(allowed).then(saved);
      }),
    ]);
  });
  choose.id = "settings-story-languages";
  choose.setAttribute("aria-label", format(s.settings.chooseLabel, { name: s.settings.languages }));
  const look = button("btn btn--text", s.settings.languagesLook, () => openWindow(s.pick.hiddenStoriesTitle, hiddenList(hiddenStories(v))));
  look.id = "settings-hidden-stories";
  look.setAttribute("aria-label", s.settings.languagesLookLabel);

  const row = settingRow(s.settings.languages, s.settings.languagesHint, choose);
  row.firstElementChild!.append(value, hidden);
  const sync = (): void => {
    value.textContent = languagesText(v.allowed);
    const count = hiddenStories(v).length;
    hidden.replaceChildren(...(v.allowed === null ? [] : [el("span", "", plural(s.settings.languagesHidden, count)), ...(count > 0 ? [look] : [])]));
  };
  sync();
  return row;
}

function hiddenStories({ allowed, stories }: LanguageValues): LanguageStory[] {
  return allowed === null ? [] : stories.filter(({ lang }) => lang === null || !allowed.includes(lang));
}

/** Which stories those are, so that a language taken for another one is noticed. */
function hiddenList(stories: readonly LanguageStory[]): HTMLElement[] {
  const s = getStrings().pick;
  const list = el("ul", "names");
  list.append(
    ...stories.slice(0, getConfig().ui.settings.hiddenStoriesMax).map(({ title, outlet, lang }) => {
      const li = el("li", "");
      const text = el("span", "", title);
      if (lang) text.lang = lang;
      const from = el("small", "", format(s.hiddenStoryFrom, { outlet, language: lang ? nameOfLanguage(lang) : s.languageUnknown }));
      from.lang = getLocale();
      text.append(from);
      li.append(text);
      return li;
    }),
  );
  return [el("p", "hint", s.hiddenStoriesText), list];
}
