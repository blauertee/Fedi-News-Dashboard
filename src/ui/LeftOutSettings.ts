import type { LeftOut } from "../sources/leftOut.js";
import { getConfig } from "../config/Config.js";
import { format, getStrings, plural } from "../lang/Strings.js";
import { button, el } from "./dom.js";
import { settingRow } from "./formParts.js";
import { word } from "./termText.js";

/**
 * "What isn't shown" on the page "Sources": how many stories the page leaves out because
 * of where they come from, and whose — whoever is missing altogether first.
 * `openWindow` shows a window with a title and a content.
 */
export function leftOutRow(rows: readonly LeftOut[], openWindow: (title: string, content: HTMLElement[]) => void): HTMLElement {
  const s = getStrings();
  const count = rows.reduce((n, r) => n + r.hidden, 0);
  const look = button("btn btn--soft", s.settings.leftOutLook, () => openWindow(s.settings.leftOut, [el("p", "hint", s.pick.leftOutText), leftOutList(rows)]));
  look.id = "settings-left-out";
  look.setAttribute("aria-label", s.settings.leftOutLookLabel);
  const row = settingRow(s.settings.leftOut, "", rows.length > 0 ? look : null);
  row.firstElementChild!.append(el("p", "set__value", rows.length > 0 ? plural(s.settings.leftOutCount, count) : s.settings.leftOutNone));
  return row;
}

function leftOutList(rows: readonly LeftOut[]): HTMLElement {
  const list = el("ul", "names");
  list.append(
    ...rows.slice(0, getConfig().ui.settings.hiddenStoriesMax).map((r) => {
      const li = el("li", "");
      const name = el("span", "", r.acct ? `@${r.acct}` : r.site!);
      name.append(el("small", "", leftOutText(r)));
      li.append(name);
      return li;
    }),
  );
  return list;
}

/** "Erscheint derzeit nicht: 3 Meldungen. Video, das nicht von einer Nachrichtenquelle kommt." */
export function leftOutText({ shown, hidden, why }: LeftOut): string {
  const { pick, ranking } = getStrings();
  if (why.length === 0) return pick.leftOutNoArticles;
  const head = shown === 0 ? plural(pick.leftOutAll, hidden) : format(pick.leftOutSome, { hidden, all: shown + hidden });
  const reasons = why.map(({ problem, count }) => (why.length > 1 ? `${word(ranking.omitted, problem)} (${count})` : word(ranking.omitted, problem)));
  return `${head} ${reasons.join("; ")}.`;
}
