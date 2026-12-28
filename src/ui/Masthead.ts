import { viewTab } from "./viewNames.js";
import type { PastEditionInfo } from "../app/EditionStore.js";
import type { WeatherGlance } from "../startpage/weather/weather.js";
import type { Daypart } from "./editionLogic.js";
import { editionDayLabel, editionLine, editionName, slugOf, type FrontView, type ViewId } from "./frontPageModel.js";
import { format, formatDay, formatDayShort, formatDegrees, formatTime, getStrings, plural } from "../lang/Strings.js";
import { arrowTarget, button, el } from "./dom.js";
import { icon, type IconName } from "./icons.js";
import { isShort, onShortChange } from "./phone.js";
import { weatherSymbol } from "./weatherSymbols.js";

/** Whether there is anything new — the one thing on the page that may change by itself. */
export type UpdateState =
  | { kind: "current" }
  /** Nobody knows: the last look failed, or is too long ago. */
  | { kind: "idle" }
  /** Looking for news because the user asked. */
  | { kind: "checking" }
  /** The user asked, and there is nothing. */
  | { kind: "none" }
  | { kind: "new"; count: number }
  /** The first edition had to be made of the last few hours; the rest of the day is still coming. */
  | { kind: "filling" }
  /** …and is there now: the edition that has it all can be shown. */
  | { kind: "complete" }
  /** No statement: a past edition is shown, or a message says what is wrong. */
  | { kind: "silent" };

export interface MastheadActions {
  onOpenWeather(): void;
  onView(id: ViewId): void;
  onCheck(): void;
  onShowNew(): void;
  loadPastEditions(): Promise<PastEditionInfo[]>;
  /** `null`: the current edition. */
  onEdition(id: string | null): void;
  onOpenSources(): void;
  onOpenInterests(): void;
  onOpenSaved(): void;
  onOpenSettings(): void;
}

interface ShownEdition {
  id: string;
  composedAt: number;
  daypart: Daypart;
  title: string;
}

/**
 * The top of the page: date, edition (a button with the list of earlier ones),
 * weather and the way to lists and settings scroll away; the bar with the tabs
 * and the update control stays.
 */
export class Masthead {
  readonly top = el("header", "top wrap");
  readonly bar = el("div", "bar");
  private readonly when: HTMLButtonElement;
  private readonly date = el("span", "when__date");
  private readonly line = el("span", "when__line");
  /** The edition without its time, for very large text on a phone. */
  private readonly lineShort = el("span", "when__name");
  /** The date where there is only one line for everything. */
  private readonly dateShort = el("b", "when__short");
  /** Stands where the top line ends and the bar begins. */
  private readonly mark = el("div", "");
  /** Lists and settings: a row of words, or — where there is only one line for everything — what the menu button shows. */
  private readonly nav = el("nav", "top__do");
  private readonly menuButton: HTMLButtonElement;
  /** "Check for news" as a symbol, where the line has room for one. */
  private readonly again: HTMLButtonElement;
  private readonly weather = el("p", "beside__weather");
  /** Stays the same element when the weather changes: the focus comes back to it. */
  private readonly toWeather: HTMLButtonElement;
  /** What it can say, from most to least: the first that has room is shown (`fitWeather`). */
  private weatherForms: Node[][] = [];
  private readonly state = el("p", "beside__state");
  private readonly editions = el("div", "pop editions");
  private readonly tabs = el("div", "tabs");
  /** At the ends of a row that goes on: for a mouse, which can't push it. The keyboard has its arrow keys, a finger the row itself. */
  private readonly ends: { back: HTMLButtonElement; forth: HTMLButtonElement };
  /** As wide as the quiet check beside the tabs, whatever that says at the moment (`giveRoom`). */
  private readonly quiet = el("span", "bar__quiet", getStrings().update.check);
  private readonly update = el("div", "update");
  private readonly topCheck: HTMLButtonElement;
  /** The solid button where there is no bar. */
  private readonly topNew: HTMLButtonElement;
  private readonly helperOnly: HTMLElement[];
  private tabOf = new Map<ViewId, HTMLButtonElement>();
  /** The edition on screen, and the current one if that is another. */
  private shown: ShownEdition | null = null;
  private current: ShownEdition | null = null;
  /** The day the date was written on. */
  private day = "";
  /** The room the tabs had when the current one was last brought into view. */
  private width = 0;

  constructor(private readonly actions: MastheadActions) {
    const s = getStrings();
    this.when = button("when", "", () => void this.toggleEditions());
    this.when.setAttribute("aria-haspopup", "true");
    this.when.setAttribute("aria-expanded", "false");
    const edition = el("span", "when__edition");
    edition.append(this.line, this.lineShort, icon("down"));
    this.when.append(this.date, this.dateShort, edition);

    const beside = el("div", "beside");
    this.weather.hidden = true;
    this.toWeather = button("", "", () => this.actions.onOpenWeather());
    this.toWeather.id = "weather-btn";
    this.toWeather.setAttribute("aria-haspopup", "dialog");
    this.weather.append(this.toWeather);
    this.state.setAttribute("role", "status");
    beside.append(this.weather, this.state);

    const { nav } = this;
    nav.id = "top-actions";
    nav.setAttribute("aria-label", s.top.actionsLabel);
    const act = (id: string, label: string, name: IconName, open: () => void): HTMLButtonElement => {
      const b = button("act", "", open);
      b.id = id;
      b.append(icon(name), el("span", "", label));
      return b;
    };
    this.topCheck = button("act top__check", s.update.check, () => this.actions.onCheck());
    this.topNew = button("btn top__new", "", () => this.actions.onShowNew());
    this.helperOnly = [
      act("discover-btn", s.top.sources, "sources", () => actions.onOpenSources()),
      act("interests-btn", s.top.interests, "interests", () => actions.onOpenInterests()),
    ];
    nav.append(
      this.topCheck,
      ...this.helperOnly,
      act("saved-btn", s.top.saved, "save", () => actions.onOpenSaved()),
      act("settings-btn", s.top.settings, "sliders", () => actions.onOpenSettings()),
    );
    this.again = button("act top__again", "", () => this.actions.onCheck());
    this.again.setAttribute("aria-label", s.update.check);
    this.again.append(icon("again"));
    this.menuButton = button("act top__menu", "", () => (this.isMenuOpen ? this.closeMenu(true) : this.openMenu()));
    this.menuButton.id = "menu-btn";
    this.menuButton.setAttribute("aria-label", s.top.menu);
    this.menuButton.setAttribute("aria-controls", nav.id);
    this.menuButton.setAttribute("aria-expanded", "false");
    this.menuButton.append(icon("menu"));
    // Before the button itself is heard: the window it opens gives the focus back to what has it now, which must still be there then.
    nav.addEventListener("click", (e) => {
      const isCheck = this.topCheck.contains(e.target as Node); // that answers in the menu
      if (this.isMenuOpen && !isCheck) this.closeMenu(true);
    }, true);
    this.editions.hidden = true;
    this.top.append(this.when, beside, this.again, nav, this.topNew, this.menuButton, this.editions);

    this.tabs.setAttribute("role", "tablist");
    this.tabs.setAttribute("aria-label", s.view.tabsLabel);
    this.tabs.addEventListener("keydown", (e) => {
      const all = [...this.tabOf.values()];
      const to = arrowTarget(e.key, all, document.activeElement as HTMLButtonElement, true);
      if (!to) return;
      e.preventDefault();
      to.click();
      to.focus();
    });
    this.tabs.addEventListener("scroll", () => this.fadeEnds(), { passive: true });
    const end = (to: "back" | "forth"): HTMLButtonElement => {
      const b = button(`strip__end strip__end--${to}`, "", () => this.pushTabs(to));
      b.append(icon(to));
      b.tabIndex = -1;
      b.setAttribute("aria-hidden", "true");
      b.addEventListener("mousedown", (e) => e.preventDefault()); // the focus stays where it is: this one may be gone in a moment
      return b;
    };
    this.ends = { back: end("back"), forth: end("forth") };
    const strip = el("div", "strip");
    strip.append(this.tabs, this.ends.back, this.ends.forth);
    const inner = el("div", "wrap bar__in");
    inner.append(strip, this.update, this.quiet);
    this.bar.append(inner);
    this.bar.hidden = true;
    this.setUpdate({ kind: "silent" });
    this.setEdition(null, null);

    document.addEventListener("pointerdown", (e) => {
      const at = e.target as Node;
      if (!this.editions.hidden && !this.top.contains(at)) this.closeEditions(false);
      if (this.isMenuOpen && !this.nav.contains(at) && !this.menuButton.contains(at)) this.closeMenu(false);
    });
    this.top.addEventListener("keydown", (e) => {
      if (this.isMenuOpen && e.key === "Escape") return this.closeMenu(true);
      if (this.editions.hidden) return;
      if (e.key === "Escape") return this.closeEditions(true);
      const items = [...this.editions.querySelectorAll<HTMLButtonElement>("button")];
      const to = arrowTarget(e.key, items, document.activeElement as HTMLButtonElement);
      if (!to) return;
      e.preventDefault();
      to.focus();
    });
  }

  /** Watch when the bar starts to stick: only then does it get its line. Call once it is in the page. */
  watchBar(): void {
    const { mark } = this;
    this.bar.before(mark);
    onShortChange(() => this.arrange());
    this.arrange();
    if (typeof IntersectionObserver !== "function") return;
    window.addEventListener("resize", () => this.fitTabs());
    // The room beside the date goes with the window, the text size, the buttons and the date.
    if (typeof ResizeObserver === "function") new ResizeObserver(() => this.fitWeather()).observe(this.weather.parentElement!);
    new IntersectionObserver(([entry]) => {
      this.bar.classList.toggle("is-stuck", entry !== undefined && !entry.isIntersecting && entry.boundingClientRect.top < 0);
    }).observe(mark);
  }

  /** How far down the page the bar begins, wherever it sticks at the moment. */
  get barTop(): number {
    return Math.round(this.mark.getBoundingClientRect().top + window.scrollY);
  }

  /** What stands above the bar besides the top line: in a new tab search and sites. */
  get above(): number {
    return Math.max(0, this.barTop - this.top.offsetHeight);
  }

  /** On a phone held sideways the top line stands in the bar: one slim line for everything (`styles/phone.css`). */
  private arrange(): void {
    const isOneLine = isShort() && !this.bar.hidden;
    if (isOneLine === this.bar.contains(this.top)) return;
    this.closeEditions(false);
    this.closeMenu(false);
    if (isOneLine) this.bar.firstElementChild!.append(this.top);
    else this.mark.before(this.top);
    this.fitTabs();
    this.fitWeather();
  }

  setSimple(simple: boolean): void {
    for (const b of this.helperOnly) b.hidden = simple;
  }

  /** Name the edition on screen; `current` when that is a past one. */
  setEdition(shown: ShownEdition | null, current: ShownEdition | null, now = Date.now()): void {
    this.shown = shown;
    this.current = current;
    this.when.disabled = shown === null;
    this.sayWhen(now);
    this.closeEditions(false);
  }

  /** Say today's date, and the edition as seen from today, if the day has changed since. */
  keepDate(now = Date.now()): void {
    if (this.day !== new Date(now).toDateString()) this.sayWhen(now);
  }

  private sayWhen(now: number): void {
    const { shown } = this;
    this.day = new Date(now).toDateString();
    const s = getStrings().top;
    const date = formatDay(now);
    this.date.textContent = date;
    this.dateShort.textContent = formatDayShort(now);
    this.line.textContent = shown ? editionLine(shown, now) : "";
    this.lineShort.textContent = shown ? editionName(shown, now) : "";
    if (shown) {
      this.when.setAttribute("aria-label", format(s.editionButton, { date, edition: editionName(shown, now), time: formatTime(shown.composedAt) }));
    } else this.when.setAttribute("aria-label", date);
  }

  /** The name of an edition being prepared, in place of the line. */
  setPending(name: string): void {
    this.line.textContent = this.lineShort.textContent = name;
  }

  /**
   * Now and tomorrow, in a button that shows the rest: the only way there, so it gets
   * shorter where there is little room, down to the symbol, but never goes. The credit
   * stands at the foot of the page, and in there.
   */
  setWeather(glance: WeatherGlance | null): void {
    const { top: s, weather, startPage } = getStrings();
    this.weather.hidden = glance === null;
    if (!glance) return this.fitWeather();
    const text = this.toWeather;
    const place = glance.placeName;
    const { temperature, condition, isDay } = glance.now ?? { ...glance.today, temperature: glance.today.max, isDay: true };
    const degrees = formatDegrees(temperature);
    const now = format(s.weatherNow, { place, temperature: degrees });
    const next = glance.tomorrow ? format(s.weatherTomorrow, { temperature: formatDegrees(glance.tomorrow.max) }) : null;
    text.title = startPage.weather.attribution;
    text.setAttribute("aria-label", format(weather.open, { place, summary: next ? `${now} · ${next}` : now }));
    const words = (t: string): Node => document.createTextNode(t);
    this.weatherForms = [
      ...(next ? [[words(now), el("span", "beside__tomorrow", `\u00a0· ${next}`)]] : []),
      [words(now)],
      [weatherSymbol(condition, isDay), words(degrees)],
      [weatherSymbol(condition, isDay)],
    ];
    this.fitWeather();
  }

  /** The longest form of the weather that has room. */
  private fitWeather(): void {
    // On a phone with large text not even the symbol fits beside the date: then it has a line, shared with "Up to date".
    this.top.classList.toggle("top--row", !this.weather.hidden && this.weather.parentElement!.offsetTop >= this.when.offsetTop + this.when.offsetHeight - 1);
    const room = this.weather.clientWidth;
    if (room === 0) return; // not on the screen, or none given: when that changes it is asked again
    for (const form of this.weatherForms) {
      this.toWeather.replaceChildren(...form);
      if (this.toWeather.getBoundingClientRect().width <= room + 0.5) return;
    }
  }

  // ---- tabs ---------------------------------------------------------------------

  setViews(views: readonly FrontView[]): void {
    const s = getStrings().view;
    this.tabOf = new Map(
      views.map(({ id }) => {
        const tab = button("tab", viewTab(id), () => this.actions.onView(id));
        tab.id = `tab-${slugOf(id)}`;
        tab.setAttribute("role", "tab");
        tab.setAttribute("aria-controls", `view-${slugOf(id)}`);
        tab.dataset["label"] = viewTab(id);
        return [id, tab];
      }),
    );
    this.tabs.replaceChildren(...this.tabOf.values());
    // One view needs no choice, hence no bar: the update control stands in the top line then.
    this.bar.hidden = views.length < 2;
    this.top.classList.toggle("top--nobar", views.length === 1);
    this.arrange();
  }

  select(id: ViewId): void {
    const row = this.tabs;
    const hadFocus = row.contains(document.activeElement);
    for (const [view, tab] of this.tabOf) {
      const on = view === id;
      tab.setAttribute("aria-selected", String(on));
      tab.tabIndex = on ? 0 : -1;
    }
    const tab = this.tabOf.get(id);
    if (!tab) return this.fitTabs();
    if (hadFocus) tab.focus({ preventScroll: true }); // Back turned the page: the row's one stop goes along
    this.giveRoom();
    this.centre(tab);
    this.fadeEnds();
  }

  /**
   * The bar is one line, however many tabs there are. Where they don't fit, the row scrolls sideways and fades
   * where it goes on, with the current one in view: after a change of room again, but never against
   * somebody who has pushed it along.
   */
  private fitTabs(): void {
    this.giveRoom();
    const current = [...this.tabOf.values()].find((t) => t.tabIndex === 0);
    if (current && this.tabs.clientWidth !== this.width) this.centre(current);
    this.fadeEnds();
  }

  /**
   * With many tabs the quiet check goes up into the top line, as it always does in a narrow window, and leaves
   * them the bar. That depends on the names and the window only, not on what the check says: nothing moves for that.
   */
  private giveRoom(): void {
    const last = this.tabs.lastElementChild;
    const needed = last instanceof HTMLElement ? last.offsetLeft + last.offsetWidth : 0;
    const isFull = needed + this.quiet.offsetWidth > this.tabs.parentElement!.parentElement!.clientWidth;
    this.bar.classList.toggle("bar--full", isFull);
    this.top.classList.toggle("top--full", isFull);
  }

  private centre(tab: HTMLElement): void {
    const row = this.tabs;
    this.width = row.clientWidth;
    if (row.scrollWidth > row.clientWidth) row.scrollLeft = tab.offsetLeft - row.clientWidth / 2 + tab.offsetWidth / 2;
  }

  /** Fade the ends at which the row goes on. */
  private fadeEnds(): void {
    const { scrollLeft, clientWidth, scrollWidth, classList } = this.tabs;
    const isCut = scrollWidth > clientWidth + 1;
    classList.toggle("is-cut", isCut);
    classList.toggle("is-cut-back", isCut && scrollLeft > 1);
    classList.toggle("is-cut-forth", isCut && scrollLeft < scrollWidth - clientWidth - 1);
  }

  /** On to the tabs behind an end: the first one that is cut there comes to stand at the other. */
  private pushTabs(to: "back" | "forth"): void {
    const row = this.tabs;
    const edge = this.ends[to].offsetWidth;
    const [from, until] = [row.scrollLeft + edge, row.scrollLeft + row.clientWidth - edge];
    const all = [...this.tabOf.values()];
    const cut = to === "forth" ? all.find((t) => t.offsetLeft + t.offsetWidth > until) : all.filter((t) => t.offsetLeft < from).at(-1);
    if (!cut) return;
    const left = to === "forth" ? cut.offsetLeft - edge : cut.offsetLeft + cut.offsetWidth + edge - row.clientWidth;
    row.scrollTo({ left, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }

  setFinished(finished: ReadonlySet<ViewId>): void {
    const s = getStrings().view;
    for (const [id, tab] of this.tabOf) {
      const done = finished.has(id);
      tab.classList.toggle("is-finished", done);
      if (done) tab.setAttribute("aria-label", format(s.finishedName, { name: viewTab(id) }));
      else tab.removeAttribute("aria-label");
    }
  }

  // ---- anything new? ---------------------------------------------------------------

  setUpdate(state: UpdateState): void {
    this.drawUpdate(state);
    this.fitTabs(); // the control takes its room from theirs
  }

  private drawUpdate(state: UpdateState): void {
    const s = getStrings().update;
    const hadFocus = this.update.contains(document.activeElement);
    const offer =
      state.kind === "new"
        ? { long: plural(s.showNew, state.count), short: plural(s.showNewShort, state.count) }
        : state.kind === "complete"
          ? { long: s.showComplete, short: s.showCompleteShort }
          : null;
    this.bar.classList.toggle("bar--new", offer !== null);
    this.top.classList.toggle("top--new", offer !== null);
    this.update.className = `update${offer ? "" : " update--quiet"}`;
    this.update.dataset["state"] = state.kind;
    // Beside a bar its room is kept: without, the line above the stories could become lower.
    const isOver = state.kind === "silent" || offer !== null;
    this.topCheck.hidden = isOver && this.bar.hidden;
    this.topCheck.classList.toggle("is-over", isOver);
    this.again.hidden = isOver;
    this.again.disabled = this.topCheck.disabled = state.kind === "checking";
    this.topCheck.replaceChildren(icon("again"), el("span", "", state.kind === "checking" ? s.checking : s.check));
    const nothing = format(s.noneNew, { time: formatTime(this.shown?.composedAt ?? Date.now()) });
    // While it is being looked into, what was said last still holds.
    const said =
      state.kind === "current" || state.kind === "none" ? s.upToDate : state.kind === "filling" ? s.filling : state.kind === "checking" ? this.state.textContent : "";
    if (this.state.textContent !== said) this.state.replaceChildren(el("span", "", said ?? ""));
    this.topCheck.dataset["said"] = said ?? ""; // in the menu it stands below the words
    this.topNew.hidden = offer === null || !this.bar.hidden;
    if (offer) this.topNew.textContent = offer.long;

    if (state.kind === "silent") return this.update.replaceChildren();
    if (offer) {
      const show = button("btn", "", () => this.actions.onShowNew());
      show.setAttribute("aria-label", offer.long);
      show.append(el("span", "update__long", offer.long), el("span", "update__short", offer.short));
      this.update.replaceChildren(show);
      if (hadFocus) show.focus({ preventScroll: true });
      return;
    }
    if (state.kind === "none") {
      const p = el("p", "update__none", nothing);
      p.tabIndex = -1;
      this.update.replaceChildren(p);
      if (hadFocus) p.focus({ preventScroll: true }); // the button is gone for a moment: this is its answer
      return;
    }
    const checking = state.kind === "checking";
    const check = button("btn btn--text", checking ? s.checking : s.check, () => this.actions.onCheck());
    if (checking) check.setAttribute("aria-disabled", "true");
    this.update.replaceChildren(check);
    if (hadFocus) check.focus({ preventScroll: true });
  }

  // ---- the menu of a narrow window ---------------------------------------------------

  private get isMenuOpen(): boolean {
    return this.nav.classList.contains("is-shown");
  }

  private openMenu(): void {
    this.closeEditions(false);
    this.nav.classList.add("is-shown");
    this.menuButton.setAttribute("aria-expanded", "true");
    [...this.nav.querySelectorAll("button")].find((b) => b.offsetParent !== null && !b.disabled)?.focus({ preventScroll: true });
  }

  private closeMenu(refocus: boolean): void {
    if (!this.isMenuOpen) return;
    this.nav.classList.remove("is-shown");
    this.menuButton.setAttribute("aria-expanded", "false");
    if (refocus) this.menuButton.focus({ preventScroll: true });
  }

  // ---- list of editions --------------------------------------------------------------

  private async toggleEditions(): Promise<void> {
    if (!this.editions.hidden) return this.closeEditions(false);
    const s = getStrings().edition;
    const now = Date.now();
    const past = await this.actions.loadPastEditions();
    const current = this.current ?? this.shown;
    if (!current) return;
    const line = (e: ShownEdition, id: string | null): HTMLElement => {
      const li = el("li", "");
      const isShown = e.id === this.shown?.id;
      const b = button("", "", () => {
        this.closeEditions(true);
        if (!isShown) this.actions.onEdition(id);
      });
      b.dataset["edition"] = e.id;
      if (isShown) b.setAttribute("aria-current", "true");
      const time = format(s.stand, { time: formatTime(e.composedAt) });
      b.append(el("b", "", editionDayLabel(e, now)), " ", el("span", "", `· ${time}${isShown ? ` · ${s.shown}` : ""}`), el("em", "", e.title));
      li.append(b);
      return li;
    };
    const list = el("ul", "");
    list.append(line(current, null), ...past.map((e) => line(e, e.id)));
    this.editions.replaceChildren(el("h2", "", s.listTitle), list);
    this.editions.hidden = false;
    this.when.setAttribute("aria-expanded", "true");
    this.editions.querySelector("button")?.focus({ preventScroll: true });
  }

  /** Close the menu or the list of editions; whether one was open. */
  closePopover(): boolean {
    const wasOpen = !this.editions.hidden || this.isMenuOpen;
    this.closeEditions(true);
    this.closeMenu(true);
    return wasOpen;
  }

  private closeEditions(refocus: boolean): void {
    if (this.editions.hidden) return;
    this.editions.hidden = true;
    this.when.setAttribute("aria-expanded", "false");
    if (refocus) this.when.focus({ preventScroll: true });
  }
}
