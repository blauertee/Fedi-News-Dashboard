import { SHARED_POSTS, type SharedPosts } from "../sources/gate.js";
import { format, getStrings } from "../lang/Strings.js";
import { button, el } from "./dom.js";
import { radioList, settingRow } from "./formParts.js";

export interface SharedPostsActions {
  /** Applied when the settings close. */
  onSharedPosts(choice: SharedPosts): Promise<void>;
}

/** What the choice is called: "Nur von Nachrichtenquellen". */
export function sharedPostsText(choice: SharedPosts): string {
  const s = getStrings().settings;
  return { news: s.sharedNews, none: s.sharedNone, all: s.sharedAll }[choice];
}

/** Which merely boosted stories the page shows: three choices, each with what it means. */
export function sharedPostsForm(prefix: string, chosen: SharedPosts, change: (choice: SharedPosts) => void): HTMLElement {
  const s = getStrings().settings;
  const notes: Record<SharedPosts, string> = { news: s.sharedNewsHint, none: s.sharedNoneHint, all: s.sharedAllHint };
  const options = SHARED_POSTS.map((id) => ({ id, name: sharedPostsText(id), note: notes[id] }));
  return radioList(`${prefix}-shared`, s.shared, options, chosen, change);
}

/** The setting among the others: what is chosen, and the way to change it. `openWindow` shows a window with a title and a content. */
export function sharedPostsRow(v: { sharedPosts: SharedPosts }, actions: SharedPostsActions, openWindow: (title: string, content: HTMLElement[]) => void, saved: () => void): HTMLElement {
  const s = getStrings().settings;
  const value = el("p", "set__value", sharedPostsText(v.sharedPosts));
  const choose = button("btn btn--soft", s.choose, () => {
    openWindow(s.shared, [
      el("p", "hint", s.sharedHint),
      sharedPostsForm("settings", v.sharedPosts, (choice) => {
        v.sharedPosts = choice;
        value.textContent = sharedPostsText(choice);
        void actions.onSharedPosts(choice).then(saved);
      }),
    ]);
  });
  choose.id = "settings-shared";
  choose.setAttribute("aria-label", format(s.chooseLabel, { name: s.shared }));
  const row = settingRow(s.shared, s.sharedShort, choose);
  row.firstElementChild!.append(value);
  return row;
}
