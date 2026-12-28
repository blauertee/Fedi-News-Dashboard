import { hostOf, initialOf, type FrequentSite } from "../startpage/frequentSites.js";
import { getConfig } from "../config/Config.js";
import { format, getStrings } from "../lang/Strings.js";
import { button, el } from "./dom.js";
import { icon } from "./icons.js";
import type { NewTabHead } from "./NewTabHead.js";

/** What the row below the field shows. */
export type SitesRow =
  /** Not wanted, or not to be had: no row. */
  | { kind: "none" }
  /** Not decided yet: the offer to ask the browser. `denied`: it was asked, and the user said no. */
  | { kind: "offer"; denied?: boolean }
  /** Turned down just now: where they can still be switched on. */
  | { kind: "turnedDown" }
  /** The browser has still to answer; the row keeps its place. */
  | { kind: "waiting" }
  | { kind: "sites"; sites: readonly FrequentSite[] }
  /** Allowed just now, and the browser has none. */
  | { kind: "noneYet" };

export interface StartBlockActions {
  /** Enter, or the button: go to the address, or search. Rejects if the browser wouldn't. */
  onSubmit(text: string): Promise<void>;
  onShowSites(): void;
  onTurnDownSites(): void;
}

/**
 * The top of a new tab: the day and the weather (`NewTabHead`), a field for a search or an
 * address, and the sites the user visits most. It stands above whatever the page shows — the
 * news, the sign-in, the setup — and is there before any of them. It never takes the focus: in a
 * new tab that belongs to the address bar. What is typed stays in the field until Enter.
 */
export class StartBlock {
  readonly element = el("header", "start");
  private readonly form = el("form", "find wrap");
  private readonly field = el("input", "find__field");
  private readonly say = el("p", "hint find__say");
  private readonly row = el("div", "start__sites wrap");

  constructor(
    head: NewTabHead,
    private readonly actions: StartBlockActions,
  ) {
    const s = getStrings().newTab;
    const { form, field, say } = this;
    form.setAttribute("role", "search");
    form.noValidate = true;
    field.id = "newtab-search";
    field.type = "text"; // of type "search" it would get a second cross and lose what was typed with Escape
    field.enterKeyHint = "go";
    field.autocomplete = "off";
    field.autocapitalize = "none";
    field.spellcheck = false;
    field.maxLength = getConfig().startPage.newTab.maxQueryChars;
    field.setAttribute("aria-describedby", "newtab-say");
    this.setEngine(null);
    const go = button("find__go", "", () => {});
    go.type = "submit";
    go.setAttribute("aria-label", s.search);
    go.append(icon("right"));
    say.id = "newtab-say";
    say.setAttribute("role", "status");
    say.hidden = true;
    const box = el("div", "find__box");
    box.append(icon("search"), field, go);
    form.append(box, say);
    // A click beside the text, on the glass or the rounding, means the field.
    box.addEventListener("mousedown", (e) => {
      if (e.target === field || go.contains(e.target as Node)) return;
      e.preventDefault();
      field.focus();
    });
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const text = field.value.trim();
      if (!text) return field.focus();
      say.hidden = true;
      actions.onSubmit(text).catch(() => {
        say.textContent = s.searchFailed;
        say.hidden = false;
      });
    });
    this.row.hidden = true;
    // The head stands above (styles/new-tab.css); the Tab key comes to the field first.
    this.element.append(form, this.row, head.element);
  }

  setSearch(on: boolean): void {
    this.form.hidden = !on;
  }

  /** The user's search engine by its name; null: nobody knows. */
  setEngine(name: string | null): void {
    const s = getStrings().newTab;
    const text = name ? format(s.placeholderWith, { engine: name }) : s.placeholder;
    this.field.placeholder = text;
    this.field.setAttribute("aria-label", text); // still there once something is typed
  }

  setSites(now: SitesRow): void {
    const { row } = this;
    const hadFocus = row.contains(document.activeElement);
    row.hidden = now.kind === "none";
    row.className = `start__sites wrap${now.kind === "sites" || now.kind === "waiting" ? " start__sites--tiles" : ""}`;
    row.replaceChildren(...this.contents(now));
    // The button pressed is gone: on with what came of it.
    if (hadFocus) row.querySelector<HTMLElement>("a, button, [tabindex]")?.focus({ preventScroll: true });
  }

  private contents(now: SitesRow): HTMLElement[] {
    const s = getStrings().newTab;
    switch (now.kind) {
      case "sites":
        return [tiles(now.sites)];
      case "offer":
        return [this.offer(now.denied === true)];
      case "turnedDown":
      case "noneYet": {
        const answer = el("p", "hint", now.kind === "noneYet" ? s.noSites : s.notShown);
        answer.setAttribute("role", "status");
        answer.tabIndex = -1;
        return [answer];
      }
      default:
        return [];
    }
  }

  /** One quiet line; pressed, the browser asks. */
  private offer(denied: boolean): HTMLElement {
    const s = getStrings().newTab;
    const line = el("div", "start__offer");
    const show = button("btn btn--text", s.showSites, () => this.actions.onShowSites());
    show.id = "newtab-show-sites";
    const hint = el("p", "hint", denied ? s.denied : s.showSitesHint);
    if (denied) hint.setAttribute("role", "status");
    const no = button("act", "", () => this.actions.onTurnDownSites());
    no.id = "newtab-no-sites";
    no.title = s.dontShowSites;
    no.setAttribute("aria-label", s.dontShowSites);
    no.append(icon("close", true));
    line.append(show, hint, no);
    return line;
  }
}

/** Plain links: a click, the middle button and Ctrl do what they do everywhere. */
function tiles(sites: readonly FrequentSite[]): HTMLElement {
  const { minIconPx } = getConfig().startPage.newTab;
  const list = el("ul", "sites");
  list.setAttribute("aria-label", getStrings().newTab.sites);
  for (const { url, name, icon: picture } of sites) {
    const link = el("a", "site");
    link.href = url;
    link.title = `${name}\n${hostOf(url)}`;
    const box = el("span", "site__icon");
    const letter = (): void => box.replaceChildren(initialOf(name));
    box.setAttribute("aria-hidden", "true");
    if (picture) {
      const img = el("img", "");
      img.alt = "";
      img.decoding = "sync"; // it is here already: no tile without its icon for a moment
      img.addEventListener("error", letter);
      // Next to nothing, like the single empty pixel some sites have for an icon. (A drawing has any size.)
      if (!picture.startsWith("data:image/svg")) img.addEventListener("load", () => img.naturalWidth < minIconPx && letter());
      img.src = picture;
      box.append(img);
    } else letter();
    link.append(box, el("span", "site__name", name));
    const li = el("li", "");
    li.append(link);
    list.append(li);
  }
  return list;
}
