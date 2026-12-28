import { setViewsOf, viewEnd, viewGoTo, viewName, viewRest } from "./viewNames.js";
import type { Near, Place } from "../app/EditionStore.js";
import type { Daypart } from "./editionLogic.js";
import { storiesOf, titleOf, type EditionPage, type StorySnapshot } from "./editionPage.js";
import type { Zone } from "../hashtags/evidence.js";
import type { WeatherGlance } from "../startpage/weather/weather.js";
import { Masthead, type MastheadActions, type UpdateState } from "./Masthead.js";
import type { NewTabHead } from "./NewTabHead.js";
import { NoticeSlot, type Notice, type NoticeKind } from "./Notice.js";
import { StoryCard, closeMenu, type StoryActions, type StoryForm } from "./StoryCard.js";
import {
  firstOpen,
  firstTitle,
  frontViews,
  isFinished,
  leftOf,
  nextView,
  slugOf,
  zonesOf,
  type FrontView,
  type InnerViewId,
  type ViewId,
} from "./frontPageModel.js";
import { getConfig } from "../config/Config.js";
import { format, getStrings, plural } from "../lang/Strings.js";
import { httpUrl } from "../util/url.js";
import { button, el, fillPage, link } from "./dom.js";
import { icon } from "./icons.js";
import { legendLine } from "./StoryReadout.js";
import type { Readout } from "../explain/readout.js";
import { firstThatApplies } from "../platform/back/BackKey.js";
import { hideWhileReading, holdPlace, scrollAlong, watchShort } from "./phone.js";
import { SlicedList } from "./SlicedList.js";
import { createLogger } from "../util/log.js";

const log = createLogger("front-page");

export interface FrontPageActions
  extends Omit<MastheadActions, "onView">,
    Omit<StoryActions, "simple" | "readoutOf" | "hasPicture" | "onNoPicture"> {
  /** These stories' pictures can't be shown: remember it for the next time the edition is drawn. */
  onNoPictures(urls: string[]): void;
  /** "Undo" on a story sent away before the page was drawn. */
  onBringBack(story: StorySnapshot, card: StoryCard): void;
  /** The line at a section's end was pressed: the page (`EditionPage`) gets the next stories behind it (`frontPageModel.openRest`). */
  onOpenRest(view: InnerViewId): Promise<void>;
  /** The user moved: remember where they are. */
  onPlace(place: Place): void;
  /** Back or Forward led to a place in another edition than the one on screen. */
  onReturnTo(place: Place): void;
  onOpenExternal(url: string): void;
  /** "Ranking of this edition", from the line that explains the read-outs. */
  onOpenRanking(): void;
}

/** What the page needs to know besides the edition itself. */
export interface PageState {
  read: ReadonlySet<string>;
  saved: ReadonlySet<string>;
  /** Stories sent away: a stub each, until the next edition. */
  dismissed: ReadonlySet<string>;
  /** Stories whose picture is known not to load. */
  broken: ReadonlySet<string>;
  /** Where to start; null: at the top of the overview. */
  place: Place | null;
  /** The current edition, when `page` is a past one. */
  current?: EditionPage | null;
  /** While "Explain the ranking" is on: every story's read-out; null for a past edition nothing was noted about. */
  readouts?: ReadonlyMap<string, Readout> | null;
}

export interface EmptyState {
  title: string;
  text: string;
  /** `helper`: not offered in simple mode. */
  actions: { label: string; helper?: boolean; onClick(): void }[];
}

/** Our part of a history entry: which edition and view, and how far down. */
interface Entry {
  edition: string;
  view: ViewId;
  y: number;
  near?: Near;
  /** How many of our entries lie before this one. */
  depth?: number;
}
const HISTORY_KEY = "fediFrontPage";

/**
 * The front page: an edition as a few short views — the overview, one for each
 * section it has, the videos, the rest — with the top line and the tabs above them.
 *
 * An edition is drawn once and then stands still. The only things that change are
 * those the user causes (read, saved, dismissed, "Also in …", the rest of a section at its end), none of which moves
 * another story, and the update control in the bar. A view is built when it is first
 * shown; what was opened of its rest, which can be hundreds of stories, bit by bit after that (`SlicedList`).
 *
 * Every view is an entry in the browser's history, so Back and Forward go from
 * view to view, each at the place it was left.
 */
export class FrontPage {
  private readonly masthead: Masthead;
  private readonly notices = new NoticeSlot();
  private readonly main: HTMLElement;
  private readonly foot = el("footer", "foot wrap");
  private page: EditionPage | null = null;
  private views: FrontView[] = [];
  private cards = new Map<string, StoryCard[]>();
  private built = new Map<ViewId, HTMLElement>();
  /** The stories of the built views with an opened rest. */
  private lists = new Map<ViewId, SlicedList>();
  private read = new Set<string>();
  private saved = new Set<string>();
  private broken = new Set<string>();
  /** Stories sent away: settled, like read ones. */
  private away = new Set<string>();
  /** Views left by "Next": the user is through with them, read or not. */
  private passed = new Set<ViewId>();
  private finished = new Set<ViewId>();
  private view: ViewId = "overview";
  /** What had the focus in a view when it was left, for Back. */
  private readonly leftAt = new Map<ViewId, HTMLElement>();
  private isPast = false;
  /** When the page was last drawn or turned to another view (`performance.now()`). */
  private turnedAt = 0;
  private simple = false;
  private explain = false;
  private readouts: ReadonlyMap<string, Readout> | null = null;
  private update: UpdateState = { kind: "silent" };
  private placeTimer: ReturnType<typeof setTimeout> | null = null;

  /** `head`: this page is a new tab, with date and weather, search and sites above the tabs (ui/StartBlock.ts). */
  constructor(
    root: HTMLElement,
    private readonly actions: FrontPageActions,
    private readonly head: NewTabHead | null = null,
  ) {
    this.masthead = new Masthead({ ...actions, onView: (id) => this.go(id) }, this.isNewTab);
    if (head) head.onOpenWeather = () => actions.onOpenWeather();
    const skip = el("a", "skip", getStrings().app.skip);
    skip.href = "#front-page";
    skip.addEventListener("click", (e) => {
      e.preventDefault(); // not an entry in the history
      this.main.focus();
    });
    this.main = el("main", "wrap");
    this.main.id = "front-page";
    this.main.tabIndex = -1;
    fillPage(root, skip, this.masthead.top, this.masthead.bar, this.notices.element, this.main, this.foot);
    watchShort();
    this.masthead.watchBar();
    hideWhileReading(window, [this.masthead.bar]);
    holdPlace(window, this.masthead.bar, () => this.built.get(this.view)?.querySelectorAll(".story, .stub, .room, .rest, .block__title, .lines li, .contents li, .end") ?? []);

    history.scrollRestoration = "manual";
    window.addEventListener("scroll", () => this.placeSoon(), { passive: true });
    window.addEventListener("popstate", (e) => this.onPopState(e.state as unknown));
  }

  get isNewTab(): boolean {
    return this.head !== null;
  }

  /** The edition on screen, or null while there is none. */
  get shown(): EditionPage | null {
    return this.page;
  }

  /** The edition on screen has nothing left to show: every story was sent away. */
  get isBlank(): boolean {
    return this.views.length === 0;
  }

  get showsPast(): boolean {
    return this.isPast;
  }

  /** Addresses of every story of the edition on screen. */
  storyUrls(): Set<string> {
    return new Set(this.page ? storiesOf(this.page).map((s) => s.url) : []);
  }

  /** What the message on the page is about. */
  get shownNotice(): NoticeKind | null {
    return this.notices.current;
  }

  /** The same, if it is on the screen and not further up or behind the setup. */
  get noticeInView(): NoticeKind | null {
    const { height, bottom } = this.notices.element.getBoundingClientRect();
    return height > 0 && bottom > height / 2 ? this.shownNotice : null;
  }

  /** The element the views stand in. */
  get container(): HTMLElement {
    return this.main;
  }

  /** Where each story of the edition on screen stands. */
  zones(): Map<string, Zone> {
    return zonesOf(this.views);
  }

  viewById(id: ViewId): FrontView | null {
    return this.views.find((v) => v.id === id) ?? null;
  }

  setSimple(simple: boolean): void {
    this.simple = simple;
    this.masthead.setSimple(simple);
    this.notices.setSimple(simple);
  }

  /** Whether "Why am I seeing this?" gives all numbers. The read-outs come with the drawing (`PageState.readouts`). */
  setExplain(on: boolean): void {
    this.explain = on;
  }

  get explains(): boolean {
    return this.explain;
  }

  setWeather(glance: WeatherGlance | null, sourceUrl: string): void {
    const href = glance ? httpUrl(sourceUrl) : null;
    if (this.head) this.head.setWeather(glance);
    else this.steadily(() => this.masthead.setWeather(glance)); // where there is no room beside the date it takes a line
    if (!href) return this.foot.replaceChildren();
    const source = link("", href, () => this.actions.onOpenExternal(href));
    source.textContent = getStrings().startPage.weather.attribution;
    this.foot.replaceChildren(source);
  }

  /**
   * Say something about the page itself. While it stands still under somebody's
   * eyes that waits for the next view — unless it is `urgent` and the page is at
   * its very top, or the user has just `asked`.
   */
  setNotice(kind: NoticeKind, notice: Notice | null, why: { urgent?: boolean; asked?: boolean } = {}): void {
    const still = !document.hidden && this.built.size > 0 && performance.now() - this.turnedAt > getConfig().ui.frontPage.settleMs;
    const now = !still || why.asked === true || (why.urgent === true && notice !== null && window.scrollY === 0);
    this.notices.set(kind, notice, now ? "now" : "later");
  }

  setUpdate(state: UpdateState): void {
    this.update = this.isPast || !this.page ? { kind: "silent" } : state;
    this.steadily(() => {
      this.masthead.setUpdate(this.update);
      this.keepDate();
    });
    this.syncEndButton();
  }

  /** A new day may have begun with the page open: the date at the top has to be right. */
  keepDate(): void {
    this.masthead.keepDate();
    this.head?.keepDate();
  }

  /** The page was hidden while it was drawn (behind the setup): make up for what needs its measures. */
  reveal(): void {
    this.hideAway();
    this.masthead.select(this.view);
  }

  /**
   * Change something above the stories — on a phone the update button takes a row of
   * its own — while they stay where they are on the screen: the page scrolls along.
   */
  private steadily(change: () => void): void {
    const top = (): number => this.main.getBoundingClientRect().top;
    const before = top();
    change();
    const moved = top() - before;
    if (this.built.size > 0) scrollAlong(moved);
  }

  // ---- drawing an edition -----------------------------------------------------------

  /** Draw an edition. `entry` says what the browser's history gets: a new step, or this one replaced. */
  show(page: EditionPage, state: PageState, entry: "push" | "replace" | "none" = "replace"): void {
    closeMenu();
    const top = this.top();
    const { current = null } = state;
    this.isPast = current !== null && current.id !== page.id;
    this.page = page;
    this.read = new Set(state.read);
    this.saved = new Set(state.saved);
    this.away = new Set(state.dismissed);
    this.broken = new Set(state.broken);
    setViewsOf(page);
    this.views = frontViews(page);
    const place = state.place?.edition === page.id ? state.place : null;
    this.passed = new Set((place?.done ?? []).filter((id): id is ViewId => this.views.some((v) => v.id === id)));
    this.cards.clear();
    this.built.clear();
    this.lists.clear();
    this.leftAt.clear();
    this.main.removeAttribute("aria-busy");
    this.main.replaceChildren();
    this.readouts = state.readouts ?? null;
    if (state.readouts !== undefined && this.views.length > 0) {
      const recomputed = this.readouts && [...this.readouts.values()].some((r) => r.isRecomputed);
      this.main.append(legendLine(recomputed, () => this.actions.onOpenRanking()));
    }
    this.masthead.setViews(this.views);
    const titled = (p: EditionPage): EditionPage & { title: string } => ({ ...p, title: titleOf(p) });
    this.masthead.setEdition(titled(page), this.isPast ? titled(current!) : null);
    this.refreshFinished();
    const start = (place && this.viewCalled(place.view)) ?? this.views[0]?.id ?? "overview";
    const { y, near } = start === place?.view ? place : { y: top, near: undefined };
    this.setUpdate(this.update); // before there are stories to keep in their place: the room it takes is part of the drawing
    this.select(start, y, near);
    if (entry !== "none") this.writeEntry({ edition: page.id, view: start, y, ...(near ? { near } : {}) }, entry);
    log.info("edition shown", { id: page.id, views: this.views.map((v) => v.id), past: this.isPast });
  }

  /** The shape of the page, standing still, while an edition is being prepared. */
  showWaiting(daypart: Daypart, first: boolean): void {
    const s = getStrings().edition;
    this.clear();
    this.masthead.setPending(s.names[daypart]);
    const wait = el("div", "wait view");
    const text = el("div", "wait__text");
    text.append(el("h1", "wait__title", format(s.composing, { edition: s.namesInline[daypart] })));
    if (first) text.append(el("p", "", s.composingHint));
    const rows = el("div", "grid wait__rows");
    rows.append(el("div", "wait__pic"), el("div", "wait__pic"));
    wait.append(el("div", "wait__pic"), text, rows);
    this.main.setAttribute("aria-busy", "true");
    this.main.replaceChildren(wait);
  }

  /** Nothing to show: say why, with what helps. */
  showEmpty(state: EmptyState): void {
    this.clear();
    const box = el("div", "empty view");
    box.append(el("h1", "empty__title", state.title), el("p", "empty__text", state.text));
    if (state.actions.length > 0) {
      const row = el("div", "btns");
      row.append(...state.actions.filter((a) => !(a.helper && this.simple)).map((a, i) => button(`btn${i ? " btn--soft" : ""}`, a.label, () => a.onClick())));
      if (row.childElementCount > 0) box.append(row);
    }
    this.main.replaceChildren(box);
  }

  private clear(): void {
    this.page = null;
    this.isPast = false;
    this.views = [];
    this.cards.clear();
    this.built.clear();
    this.lists.clear();
    this.leftAt.clear();
    this.main.removeAttribute("aria-busy");
    this.masthead.setEdition(null, null);
    this.masthead.setViews([]);
    this.setUpdate({ kind: "silent" });
  }

  // ---- stories ------------------------------------------------------------------------

  /** The user has read these (here, or in another tab). Colour and a tick; nothing moves. */
  markRead(urls: Iterable<string>): void {
    for (const url of urls) {
      this.read.add(url);
      this.cards.get(url)?.forEach((c) => c.setRead());
      for (const a of this.main.querySelectorAll<HTMLElement>("[data-same]")) {
        if (a.dataset["same"] === url) a.classList.add("is-read");
      }
    }
    this.refreshFinished();
  }

  setSaved(url: string, saved: boolean): void {
    if (saved) this.saved.add(url);
    else this.saved.delete(url);
    this.cards.get(url)?.forEach((c) => c.setSaved(saved));
  }

  /** A story was sent away; `onUndo` is its stub's way back. */
  hideStory(card: StoryCard, onUndo: () => void): void {
    card.hide(onUndo);
    this.away.add(card.story.url);
    this.refreshFinished();
  }

  unhideStory(card: StoryCard): void {
    card.unhide();
    this.away.delete(card.story.url);
    this.refreshFinished();
  }

  // ---- views ----------------------------------------------------------------------------

  /**
   * How far down a view begins: at the top of the page. In a new tab search and sites stand there,
   * and whoever has scrolled past them wants the next section, not them again: then where the
   * tabs stick — or where the page is, if that is further up: nothing moves but the stories.
   */
  private top(): number {
    return this.isNewTab ? Math.min(window.scrollY, this.masthead.barTop) : 0;
  }

  /** Go to a view: a step in the browser's history, starting at its top. */
  go(id: ViewId, focus = false): void {
    if (!this.page || !this.views.some((v) => v.id === id)) return;
    this.notices.clearPassing();
    const y = this.top();
    if (id === this.view) {
      window.scrollTo(0, y);
      return;
    }
    this.keepPlace();
    this.select(id, y);
    this.writeEntry({ edition: this.page.id, view: id, y }, "push");
    this.savePlace();
    if (focus) this.built.get(id)?.focus({ preventScroll: true });
  }

  /**
   * The phone's Back key: closes what is open on the page, else goes back a view. False at the
   * start — the first view of the current edition, however many have been looked at since —, from
   * where it leaves the app.
   */
  stepBack(): boolean {
    return firstThatApplies([
      () => closeMenu(true),
      () => this.masthead.closePopover(),
      () => {
        const first = this.views[0]?.id;
        if (!first || (this.view === first && !this.isPast)) return false;
        if ((this.ownEntry()?.depth ?? 0) > 0) history.back();
        else if (this.isPast) this.actions.onEdition(null);
        else this.go(first); // opened in the middle, where the user was the last time
        return true;
      },
    ]);
  }

  private ownEntry(): Entry | undefined {
    return (history.state as Record<string, unknown> | null)?.[HISTORY_KEY] as Entry | undefined;
  }

  /** "Next": done with this view, on to that one. */
  private next(to: ViewId): void {
    if (this.view !== "overview") {
      this.passed.add(this.view);
      this.refreshFinished();
    }
    this.go(to, true);
  }

  private select(id: ViewId, y: number, near?: Near): void {
    closeMenu();
    this.notices.settle();
    this.turnedAt = performance.now();
    const { activeElement } = document;
    if (activeElement instanceof HTMLElement && this.built.get(this.view)?.contains(activeElement)) this.leftAt.set(this.view, activeElement);
    this.view = id;
    const v = this.views.find((x) => x.id === id);
    if (v && !this.built.has(id)) {
      const section = this.draw(v, near !== undefined);
      this.built.set(id, section);
      this.main.append(section);
    }
    for (const [view, section] of this.built) section.hidden = view !== id;
    this.hideAway();
    this.masthead.select(id);
    const list = this.lists.get(id);
    if (!near || !list?.returnTo(near)) window.scrollTo(0, y);
    if (list) this.fill(id, list);
  }

  /** Draw what is open of a view's rest: at once what is on the screen, the others little by little, while the view is shown. */
  private fill(id: ViewId, list: SlicedList): void {
    list.showInSight();
    void list.run(() => this.view === id && this.lists.get(id) === list);
  }

  /** Stubs for what was sent away before the view was drawn. Now, as only a story in the page has a height to keep. */
  private hideAway(): void {
    for (const url of this.away) {
      for (const card of this.cards.get(url) ?? []) {
        if (!card.isHidden && card.element.offsetParent !== null) card.hide(() => this.actions.onBringBack(card.story, card), false);
      }
    }
  }

  /** `isFarDown`: it is opened somewhere in its rest; then its first stories can wait like the others. */
  private draw(v: FrontView, isFarDown = false): HTMLElement {
    const s = getStrings();
    const section = el("section", "view");
    section.id = `view-${slugOf(v.id)}`;
    section.setAttribute("role", "tabpanel");
    section.setAttribute("aria-labelledby", `tab-${slugOf(v.id)}`);
    section.tabIndex = -1;
    section.append(el("h1", "vh", viewName(v.id)));
    const watching = v.id === "videos";
    if (v.lead) section.append(this.card(v.lead, "lead", watching));
    if (v.stories.length > 0) {
      const opened = v.rest?.stories;
      const first = opened && isFarDown ? [] : v.stories;
      const grid = this.grid(first, "item", watching);
      section.append(grid);
      // The rest, once opened, goes on where the others end: to the eye it is one list.
      if (opened) this.listAfter(v.id, grid, first.length).reserve([...v.stories.slice(first.length), ...opened]);
    }
    if (leftOf(v.rest) > 0) section.append(this.restLine(v));
    if (v.followUps.length > 0) section.append(this.block("follow", s.overview.followUps, this.grid(v.followUps, "text", false)));
    if (v.topics.length > 0) section.append(this.block("topics", s.overview.yourTopics, this.grid(v.topics, "text", false)));
    if (v.already.length > 0) section.append(this.block(`already-${v.id}`, s.view.alreadyInOverview, this.lines(v.already)));
    if (v.id === "overview" && this.views.length > 1) section.append(this.contents());
    else section.append(this.end(v));
    return section;
  }

  private grid(stories: StorySnapshot[], form: StoryForm, watching: boolean): HTMLElement {
    const grid = el("div", "grid");
    grid.append(...stories.map((s) => this.card(s, form, watching)));
    return grid;
  }

  /** The opened rest of a view, which goes on from the `stories` in its `grid`. */
  private listAfter(id: ViewId, grid: HTMLElement, stories: number): SlicedList {
    const list = this.lists.get(id) ?? new SlicedList(grid, stories, (story) => this.card(story, "item", false), () => this.hideAway());
    this.lists.set(id, list);
    return list;
  }

  /** The quiet line at the end of a section that has more: a press puts the next of them below the others, for good, and it says how many are left. */
  private restLine(v: FrontView): HTMLElement {
    const line = button("rest", "", () => void this.openRest(v, line));
    line.append(el("span", "", viewRest(v.id as InnerViewId, leftOf(v.rest))), icon("down", true));
    return line;
  }

  private async openRest(v: FrontView, line: HTMLButtonElement): Promise<void> {
    const { page } = this;
    const had = v.rest?.stories?.length ?? 0;
    line.disabled = true;
    await this.actions.onOpenRest(v.id as InnerViewId);
    if (this.page !== page) return; // another edition took its place meanwhile
    const list = this.listAfter(v.id, line.previousElementSibling as HTMLElement, v.stories.length);
    const more = v.rest?.stories?.slice(had) ?? [];
    line.disabled = false;
    line.firstElementChild!.textContent = viewRest(v.id as InnerViewId, leftOf(v.rest));
    if (leftOf(v.rest) === 0) line.remove(); // also if there was nothing behind it any more
    this.refreshFinished();
    if (more.length === 0) return;
    list.reserve(more);
    // The button pressed is further down now, or gone: on with the first of what it brought.
    list.show(more[0]!.url)?.querySelector<HTMLElement>("a:not([tabindex]), button")?.focus({ preventScroll: true });
    if (this.view === v.id) this.fill(v.id, list);
  }

  private card(story: StorySnapshot, form: StoryForm, watching: boolean): HTMLElement {
    const card = new StoryCard(story, form, this.page!.composedAt, {
      ...this.actions,
      simple: this.simple,
      readoutOf: (s) => this.readouts?.get(s.url) ?? null,
      hasPicture: (s) => !this.broken.has(s.url),
      onNoPicture: (s) => {
        this.broken.add(s.url);
        this.actions.onNoPictures([...this.broken]);
      },
    }, watching);
    if (this.read.has(story.url)) card.setRead();
    if (this.saved.has(story.url)) card.setSaved(true);
    this.cards.set(story.url, [...(this.cards.get(story.url) ?? []), card]);
    return card.element;
  }

  private block(id: string, title: string, body: HTMLElement): HTMLElement {
    const box = el("section", "block");
    const h = el("h2", "block__title", title);
    h.id = `title-${id}`;
    box.setAttribute("aria-labelledby", h.id);
    box.append(h, body);
    return box;
  }

  /** Top stories of a section, one plain line each: they stand on the overview. */
  private lines(stories: StorySnapshot[]): HTMLElement {
    const list = el("ul", "lines");
    for (const story of stories) {
      const href = httpUrl(story.url);
      if (!href) continue;
      const a = link(this.read.has(story.url) ? "is-read" : "", href, () => this.actions.onOpen(story, story.url), () => this.actions.onSeen(story));
      a.append(el("span", "", story.title), el("span", "vh lines__read", ` (${getStrings().story.read})`));
      a.dataset["same"] = story.url;
      const li = el("li", "");
      li.append(a);
      list.append(li);
    }
    return list;
  }

  /** The way in: one line per view, and a button to the first one still open. */
  private contents(): HTMLElement {
    const s = getStrings().view;
    const nav = el("nav", "contents on-fill");
    const title = el("h2", "block__title", s.contents);
    title.id = "title-contents";
    nav.setAttribute("aria-labelledby", title.id);
    const list = el("ol", "");
    for (const v of this.views.slice(1)) {
      const line = button("contents__line", "", () => this.go(v.id, true));
      const state = el("span", "contents__state", s.finished);
      line.append(el("b", "", viewName(v.id)), el("span", "contents__first", firstTitle(v)), state);
      const li = el("li", "");
      li.dataset["view"] = v.id;
      li.append(line);
      list.append(li);
    }
    const go = button("btn btn--l contents__go", "", () => this.next((go.dataset["to"] ?? "overview") as ViewId));
    const all = el("p", "contents__all", s.allFinished);
    nav.append(title, list, go, all);
    this.syncContents(nav);
    return nav;
  }

  private syncContents(nav: HTMLElement | null = this.main.querySelector<HTMLElement>(".contents")): void {
    if (!nav) return;
    for (const li of nav.querySelectorAll<HTMLElement>("li")) {
      const done = this.finished.has(li.dataset["view"] as ViewId);
      li.classList.toggle("is-finished", done);
      // Kept in place, only made visible: the line must not re-wrap.
      li.querySelector<HTMLElement>(".contents__state")!.setAttribute("aria-hidden", String(!done));
    }
    const open = firstOpen(this.views, this.finished);
    const go = nav.querySelector<HTMLButtonElement>(".contents__go")!;
    go.hidden = open === null;
    if (open) {
      go.dataset["to"] = open.id;
      go.replaceChildren(viewGoTo(open.id as InnerViewId), icon("right"));
    }
    nav.querySelector<HTMLElement>(".contents__all")!.hidden = open !== null;
  }

  /** The end of a view: what just ended, what comes next, one button. */
  private end(v: FrontView): HTMLElement {
    const s = getStrings();
    const page = this.page!;
    const end = el("footer", "end");
    const next = nextView(this.views, v.id);
    if (next && v.id !== "overview") {
      const go = button("btn btn--l", viewGoTo(next.id as InnerViewId), () => this.next(next.id));
      go.append(icon("right"));
      end.append(
        el("h2", "end__title", viewEnd(v.id)),
        el("p", "", format(s.view.upNext, { title: firstTitle(next) })),
        go,
        button("btn btn--text", s.view.backToOverview, () => this.go("overview", true)),
      );
      return end;
    }
    // The last view, or the only one: the edition is over.
    const short = this.views.length === 1 ? `${s.edition.short} ` : "";
    end.append(el("h2", "end__title", format(s.edition.end, { edition: s.edition.namesInline[page.daypart] })));
    if (this.isPast) {
      end.append(button("btn btn--l", s.edition.toCurrent, () => this.actions.onEdition(null)));
      return end;
    }
    const showNew = button("btn btn--l end__new", "", () => this.actions.onShowNew());
    end.append(el("p", "", `${short}${s.edition.next}`));
    if (v.id !== "overview") end.append(button("btn btn--l btn--soft end__back", s.view.backToOverview, () => this.next("overview")));
    end.append(showNew); // last: it comes by itself, and must not push away what is about to be pressed
    this.syncEndButton(end);
    return end;
  }

  private syncEndButton(root: ParentNode = this.main): void {
    const b = root.querySelector<HTMLButtonElement>(".end__new");
    if (!b) return;
    const s = getStrings().update;
    b.hidden = this.update.kind !== "new" && this.update.kind !== "complete";
    if (this.update.kind === "new") b.textContent = plural(s.showNew, this.update.count);
    else if (this.update.kind === "complete") b.textContent = s.showComplete;
  }

  private refreshFinished(): void {
    const settled = { has: (url: string): boolean => this.read.has(url) || this.away.has(url) };
    this.finished = new Set(this.views.filter((v) => this.passed.has(v.id) || isFinished(v, settled)).map((v) => v.id));
    this.masthead.setFinished(this.finished);
    this.syncContents();
  }

  // ---- where the user is --------------------------------------------------------------------

  private onPopState(state: unknown): void {
    const entry = (state as Record<string, unknown> | null)?.[HISTORY_KEY] as Entry | undefined;
    if (!this.page) return;
    if (!entry) {
      if (state !== null) return; // the video player's, by Forward
      // An address like "#sports" was typed.
      const named = this.viewCalled(location.hash.slice(1));
      if (named && named !== this.view) this.go(named);
      return;
    }
    this.cancelPlace();
    if (entry.edition !== this.page.id) {
      this.actions.onReturnTo({ ...entry, done: [], at: Date.now() });
      return;
    }
    if (entry.view === this.view) return; // the player closed: nothing to do, the page stands where it stood
    const { activeElement } = document;
    const inView = !activeElement || activeElement === document.body || this.main.contains(activeElement);
    this.select(entry.view, entry.y, entry.near);
    // The keyboard was in the view that is gone now: on with what was pressed last in this one.
    if (inView) (this.leftAt.get(entry.view) ?? this.built.get(entry.view))?.focus({ preventScroll: true });
    this.savePlace();
  }

  /** Where this tab stood in edition `id` — it was reloaded, or came Back — or the view its address names. */
  ownPlace(id: string): Pick<Place, "view" | "y" | "near"> | null {
    const entry = (history.state as Record<string, unknown> | null)?.[HISTORY_KEY] as Entry | undefined;
    if (entry?.edition === id) return { view: entry.view, y: entry.y, ...(entry.near ? { near: entry.near } : {}) };
    const named = location.hash.slice(1);
    return named ? { view: named, y: 0 } : null;
  }

  private viewCalled(name: string): ViewId | null {
    return this.views.find((v) => v.id === name || slugOf(v.id) === name)?.id ?? null;
  }

  /** Bring keyboard and screen reader to the view on screen. */
  focusView(): void {
    this.built.get(this.view)?.focus({ preventScroll: true });
  }

  /** Whether every story of the overview is read, and where to go on then. */
  get readOn(): { label: string; go(): void } | null {
    const overview = this.viewById("overview");
    const open = firstOpen(this.views, this.finished);
    if (!overview || !open || !this.finished.has("overview")) return null;
    return { label: viewGoTo(open.id as InnerViewId), go: () => this.next(open.id) };
  }

  /** Note the place in the current history entry, before something else becomes current. */
  keepPlace(): void {
    this.cancelPlace();
    const own = (history.state as Record<string, unknown> | null)?.[HISTORY_KEY];
    if (this.page && own) this.writeEntry({ edition: this.page.id, ...this.standing() }, "replace");
  }

  private standing(): Pick<Entry, "view" | "y" | "near"> {
    const near = this.lists.get(this.view)?.near();
    return { view: this.view, y: Math.round(window.scrollY), ...(near ? { near } : {}) };
  }

  private placeSoon(): void {
    if (!this.page) return;
    this.cancelPlace();
    this.placeTimer = setTimeout(() => {
      this.keepPlace();
      this.savePlace();
    }, getConfig().ui.frontPage.placeSaveMs);
  }

  private cancelPlace(): void {
    if (this.placeTimer) clearTimeout(this.placeTimer);
    this.placeTimer = null;
  }

  private savePlace(): void {
    if (!this.page || this.isPast) return;
    const { id } = this.page;
    const standing = this.standing();
    // Stored as on the full page, which takes it up, too, and has nothing above its top line.
    if (this.isNewTab) standing.y = Math.max(0, standing.y - this.masthead.above);
    this.actions.onPlace({ edition: id, ...standing, done: [...this.passed], at: Date.now() });
  }

  /** A stored place as it is on this page. */
  placeHere(place: Place): Place {
    return this.isNewTab && place.y > 0 ? { ...place, y: place.y + this.masthead.above } : place;
  }

  private writeEntry(entry: Entry, how: "push" | "replace"): void {
    try {
      const depth = (this.ownEntry()?.depth ?? (how === "push" ? 0 : undefined)) as number | undefined;
      const own = depth === undefined ? entry : { ...entry, depth: how === "push" ? depth + 1 : depth };
      const state = { ...(how === "replace" ? (history.state as object | null) : {}), [HISTORY_KEY]: own };
      if (how === "push") history.pushState(state, "");
      else history.replaceState(state, "");
    } catch (err) {
      log.debug("no history here", String(err)); // a sandboxed page: Back just doesn't know the views
    }
  }
}
