import type { FeedSource, MastodonList } from "../mastodon/MastodonApi.js";
import { TEXT_SIZES, THEMES, type Appearance } from "../app/AppearanceStore.js";
import { getConfig } from "../config/Config.js";
import { getStrings, format, plural } from "../lang/Strings.js";
import type { LocaleChoice } from "../lang/locale.js";
import { languageSelect, type LanguagePickerState } from "./languagePicker.js";
import { arrowTarget, button, el } from "./dom.js";
import { createDialog, type DialogParts } from "./dialog.js";
import { checkList, choice, optionOf, selectBox, setChoice, settingRow, textField, toggleRow, type CheckOption } from "./formParts.js";
import { HashtagSettings, type HashtagActions } from "./HashtagSettings.js";
import type { HashtagState } from "../hashtags/state.js";
import { languageRow, type LanguageActions, type LanguageValues } from "./LanguageSettings.js";
import { leftOutRow } from "./LeftOutSettings.js";
import type { LeftOut } from "../sources/leftOut.js";
import { sharedPostsRow, type SharedPostsActions } from "./SharedPostsSettings.js";
import type { SharedPosts } from "../sources/gate.js";
import { icon } from "./icons.js";
import { showOverlay } from "./overlays.js";
import type { HomeRegion } from "../region/region.js";
import { regionPicker, regionText, type RegionActions } from "./regionPicker.js";
import { weatherPicker, type WeatherActions, type WeatherChoice } from "./weatherPicker.js";
import { PlaceGate } from "./placeGate.js";
import { browserPagesForm } from "./BrowserPagesSettings.js";
import { newTabRows, type NewTabActions, type NewTabValues } from "./StartBlockSettings.js";
import type { BrowserPages } from "../platform/ext/BrowserPages.js";
import { createLogger } from "../util/log.js";

const log = createLogger("settings-ui");

/** An outlet as the lists offer it: its id there (a domain) and its name. */
export type OutletChoice = CheckOption;

/** Everything the dialog shows; read anew on every `open`, so it is never stale. */
export interface SettingsValues {
  appearance: Appearance;
  simpleMode: boolean;
  feedSource: FeedSource;
  /** How far back the pool reaches, in hours. */
  hours: number;
  /** Minutes between two checks for news; 0 = only when asked. */
  refreshMinutes: number;
  /** Undefined where the build has no background refresh. */
  backgroundRefresh?: boolean;
  /** Undefined where articles can't open in a reader view. */
  readerView?: boolean;
  /** …which is the app's own, not the browser's. */
  readsInApp?: boolean;
  /** Undefined where the page is no new tab. */
  newTab?: NewTabValues;
  weather: WeatherChoice;
  /** "Explain the ranking" is on. */
  explainRanking: boolean;
  /** Which languages stories may be in, and which there are. */
  languages: LanguageValues;
  /** What becomes of stories the followed accounts merely boosted. */
  sharedPosts: SharedPosts;
  /** Whose stories the page leaves out because of where they come from. */
  leftOut: LeftOut[];
  /** Outlets seen in the news, by name. */
  outlets: OutletChoice[];
  /** Outlet ids, most preferred first. */
  primary: string[];
  /** Outlets that count as from the region whatever their stories say. */
  regional: string[];
  /** Outlets taken for satire, whoever says so. */
  satire: string[];
  region: HomeRegion | null;
  /** Domains the user hides. */
  hidden: OutletChoice[];
  /** The hashtags the app follows by itself, and whether it does. */
  hashtags: HashtagState;
}

/** Who is signed in, as their server tells it. */
export interface SignedInAccount {
  acct: string;
  /** How many accounts they follow; null if the server doesn't say. */
  following: number | null;
}

/** What the settings and the setup checklist can both change. */
export interface SettingsActions extends WeatherActions, RegionActions, HashtagActions, LanguageActions, SharedPostsActions, NewTabActions {
  /** Null where the page can't be the browser's new-tab or home page. */
  readonly browserPages: BrowserPages | null;
  load(): Promise<SettingsValues>;
  /** Costs a request, so it is asked only when a view shows it. */
  loadAccount(): Promise<SignedInAccount>;
  onAppearance(appearance: Appearance): void;
  onSimpleMode(on: boolean): void;
  onBackgroundRefresh(on: boolean): void;
  onReaderView(on: boolean): void;
  onPrimary(ids: string[]): Promise<void>;
  onRegional(ids: string[]): Promise<void>;
  onSatire(ids: string[]): Promise<void>;
  onOpenSources(): void;
}

export interface SettingsDialogOptions extends SettingsActions {
  instance: string;
  /**
   * The user's lists, offered as feed sources. Asked when the settings
   * are first shown (opening the page must cost no request), again if that failed.
   */
  loadLists(): Promise<MastodonList[]>;
  language: LanguagePickerState;
  onChangeLanguage(choice: LocaleChoice): void;
  onFeedSource(source: FeedSource): void;
  onHours(hours: number): void;
  onRefreshMinutes(minutes: number): void;
  onShowAgain(id: string): Promise<void>;
  onExplainRanking(on: boolean): void;
  /** To the table of every story that was up for selection. */
  onOpenRanking(): void;
  onOpenInterests(): void;
  onOpenSetup(): void;
  onLogout(): void;
  /** The dialog closed: changes that need the pool rebuilt, or another edition, are applied once, here. */
  onClose(): void;
  /** "Back up the settings" (ui/ProfileTransferSection); absent where unsupported. */
  transferSection?: HTMLElement;
}

export type SettingsFocus = "hours" | "hidden" | "languages" | "shared" | "town";

const PAGES = ["display", "news", "sources", "topics", "extras", "simple", "account"] as const;
type PageId = (typeof PAGES)[number];

const FOCUS: Record<SettingsFocus, { page: PageId; target: string }> = {
  hours: { page: "news", target: "#settings-hours" },
  hidden: { page: "sources", target: "#settings-hidden" },
  languages: { page: "news", target: "#settings-story-languages" },
  shared: { page: "news", target: "#settings-shared" },
  town: { page: "extras", target: "#settings-town" },
};

/**
 * Settings, in two windows. The short one is all there is in simple mode: text
 * size, light or dark — and the way to the other, "All settings".
 * That one has everything, in a few short pages. Every change takes effect at
 * once; a changed source, time span, language of stories or rule for boosts when the window closes.
 */
export class SettingsDialog {
  private readonly short: DialogParts;
  private readonly full: DialogParts;
  private readonly picker: DialogParts;
  /** The place field in the open picker window, if it has one: unpicked text keeps the window open. */
  private pickGate: PlaceGate | null = null;
  /** Text size and theme, once per window. */
  private readonly looks: { size: HTMLElement; theme: HTMLElement }[] = [];
  private readonly tabs = {} as Record<PageId, HTMLButtonElement>;
  private readonly pages = {} as Record<PageId, HTMLElement>;
  private readonly note = el("p", "hint sets__note");
  private lists: MastodonList[] | null = null;
  private account: SignedInAccount | null = null;
  private values: SettingsValues | null = null;

  constructor(
    root: HTMLElement,
    private readonly opts: SettingsDialogOptions,
  ) {
    const s = getStrings();
    this.short = createDialog(root, "settings-short", s.settings.title);
    this.full = createDialog(root, "settings-dialog", s.settings.title, { size: "xl", tall: true });
    const done = button("btn", s.pick.done, () => {
      if (this.pickGate?.allowsLeaving() === false) return;
      this.picker.dialog.close();
    });
    done.id = "pick-done";
    this.picker = createDialog(root, "pick-dialog", "", { foot: [done] });
    this.picker.dialog.addEventListener("cancel", (e) => {
      if (this.pickGate?.allowsLeaving() === false) e.preventDefault(); // Escape: same as "Done"
    });
    this.note.setAttribute("role", "status");
    this.buildShort();
    this.buildFull();
    this.full.dialog.addEventListener("close", () => this.opts.onClose());
  }

  private buildShort(): void {
    const s = getStrings().settings;
    const look = this.look("settings-short");
    const label = el("span", "", s.all);
    label.append(el("span", "", s.allText));
    const toAll = button("all-settings", "", () => {
      this.short.dialog.close();
      this.showFull("display");
    });
    toAll.id = "settings-all";
    toAll.append(label, icon("right"));
    this.short.body.append(look.size, look.theme, toAll);
  }

  /** Names left, one page right (on a narrow screen: above). */
  private buildFull(): void {
    const s = getStrings().settings;
    const nav = el("div", "sets__nav");
    nav.setAttribute("role", "tablist");
    nav.setAttribute("aria-orientation", "vertical");
    nav.setAttribute("aria-label", s.nav);
    const box = el("div", "sets");
    box.append(nav);
    for (const id of PAGES) {
      const tab = button("", s.groups[id], () => this.show(id));
      tab.id = `settings-tab-${id}`;
      tab.setAttribute("role", "tab");
      tab.setAttribute("aria-controls", `settings-page-${id}`);
      nav.append(tab);
      const page = el("div", "sets__page");
      page.id = `settings-page-${id}`;
      page.setAttribute("role", "tabpanel");
      page.setAttribute("aria-labelledby", tab.id);
      box.append(page);
      this.tabs[id] = tab;
      this.pages[id] = page;
    }
    nav.addEventListener("keydown", (e) => {
      const to = arrowTarget(e.key, PAGES, PAGES.find((id) => this.tabs[id] === document.activeElement)!);
      if (!to) return;
      e.preventDefault();
      this.show(to);
      this.tabs[to].focus();
    });
    this.full.body.replaceWith(box);
  }

  /** `focus`: go straight to one of the settings of the full window. */
  async open(focus?: SettingsFocus): Promise<void> {
    const v = (this.values = await this.opts.load());
    if (this.short.dialog.open || this.full.dialog.open) return;
    this.tick();
    if (v.simpleMode && !focus) return showOverlay(this.short.dialog);
    this.showFull(focus ? FOCUS[focus].page : "display");
    if (!focus) return;
    const target = this.full.dialog.querySelector<HTMLElement>(FOCUS[focus].target);
    target?.scrollIntoView({ block: "center" });
    target?.focus();
  }

  close(): void {
    this.short.dialog.close();
    this.full.dialog.close();
  }

  private showFull(page: PageId): void {
    const v = this.values!;
    const content: Record<PageId, HTMLElement[]> = {
      display: this.display(v),
      news: this.news(v),
      sources: this.sources(v),
      topics: this.topics(v),
      extras: this.extras(v),
      simple: this.simple(v),
      account: this.accountPage(),
    };
    for (const id of PAGES) this.pages[id].replaceChildren(...content[id]);
    this.tick();
    showOverlay(this.full.dialog);
    this.show(page);
    this.tabs[page].focus();
    if (this.lists === null) void this.fetchLists();
    void this.fetchAccount();
  }

  private show(page: PageId): void {
    for (const id of PAGES) {
      const on = id === page;
      this.tabs[id].setAttribute("aria-selected", String(on));
      this.tabs[id].tabIndex = on ? 0 : -1;
      this.pages[id].hidden = !on;
    }
    this.pages[page].scrollTop = 0;
    this.tabs[page].scrollIntoView({ block: "nearest", inline: "nearest" });
    this.note.textContent = "";
    this.pages[page].append(this.note);
  }

  // ---- the pages -----------------------------------------------------------------------

  private look(prefix: string): { size: HTMLElement; theme: HTMLElement } {
    const change = (part: Partial<Appearance>): void => {
      const v = this.values!;
      v.appearance = { ...v.appearance, ...part };
      this.opts.onAppearance(v.appearance);
    };
    const s = getStrings().settings;
    const themes = { auto: s.themeAuto, light: s.themeLight, dark: s.themeDark };
    const look = {
      size: textSizeChoice(`${prefix}-size`, (textSize) => change({ textSize })),
      theme: choice(`${prefix}-theme`, s.theme, THEMES.map((t) => [t, themes[t]]), (theme) => change({ theme })),
    };
    this.looks.push(look);
    return look;
  }

  /** Both windows show what is set now. */
  private tick(): void {
    const { textSize, theme } = this.values!.appearance;
    for (const look of this.looks) {
      setChoice(look.size, textSize);
      setChoice(look.theme, theme);
    }
  }

  private display(v: SettingsValues): HTMLElement[] {
    const { language: s, ranking, browserPages } = getStrings();
    const pages = this.opts.browserPages;
    this.looks.length = 1; // the short window's stay
    const { size, theme } = this.look("settings");
    const pick = languageSelect("settings-language", "input", this.opts.language);
    pick.setAttribute("aria-label", s.label);
    pick.addEventListener("change", () => this.opts.onChangeLanguage(pick.value));
    const table = settingRow(ranking.table, ranking.tableHint, this.leave("settings-ranking", ranking.tableOpen, () => this.opts.onOpenRanking()));
    table.hidden = !v.explainRanking;
    const explain = toggleRow("settings-explain", ranking.setting, ranking.settingHint, v.explainRanking, (on) => {
      v.explainRanking = on;
      table.hidden = !on;
      this.opts.onExplainRanking(on);
    });
    return [
      size,
      theme,
      settingRow(s.label, s.hint, pick),
      ...(pages ? [settingRow(browserPages.title, browserPages.hint, browserPagesForm("settings", pages), true)] : []),
      ...(v.newTab ? newTabRows("settings", v.newTab, this.opts) : []),
      explain,
      table,
    ];
  }

  private news(v: SettingsValues): HTMLElement[] {
    const s = getStrings().settings;
    const source = selectBox("settings-feed-source", s.feedSource, [], "", (value) => {
      const next: FeedSource = value === "home" ? { kind: "home" } : { kind: "list", listId: value.slice("list:".length) };
      v.feedSource = next;
      this.opts.onFeedSource(next);
    });
    this.fillFeeds(source, v.feedSource);
    const { spanHours, refreshMinutes } = getConfig().ui.settings;
    const hours = selectBox("settings-hours", s.span, withCurrent(spanHours, v.hours).map((n) => [String(n), plural(s.spanHours, n)]), String(v.hours), (value) => this.opts.onHours(Number(value)));
    const minutes = selectBox(
      "settings-refresh",
      s.refresh,
      withCurrent(refreshMinutes, v.refreshMinutes).map((n) => [String(n), n > 0 ? plural(s.refreshMinutes, n) : s.refreshNever]),
      String(v.refreshMinutes),
      (value) => this.opts.onRefreshMinutes(Number(value)),
    );
    const openWindow = (title: string, content: HTMLElement[]): void => this.openPicker(title, content);
    const saved = (): void => this.say(s.saved);
    return [
      settingRow(s.feedSource, s.feedSourceHint, source),
      sharedPostsRow(v, this.opts, openWindow, saved),
      languageRow(v.languages, this.opts, openWindow, saved),
      settingRow(s.span, s.spanHint, hours),
      settingRow(s.refresh, s.refreshHint, minutes),
      ...(v.backgroundRefresh === undefined
        ? []
        : [toggleRow("settings-background", s.background, s.backgroundHint, v.backgroundRefresh, (on) => this.opts.onBackgroundRefresh(on))]),
    ];
  }

  private async fetchLists(): Promise<void> {
    this.lists = []; // being asked for
    try {
      this.lists = await this.opts.loadLists();
      // The dialog may have been closed and opened again meanwhile, with a select of its own.
      const select = this.pages.news.querySelector<HTMLSelectElement>("#settings-feed-source");
      if (select) this.fillFeeds(select, this.values!.feedSource);
    } catch (err) {
      log.warn("lists fetch failed (only the home timeline is offered)", err);
      this.lists = null; // once more next time
    }
  }

  private fillFeeds(select: HTMLSelectElement, current: FeedSource): void {
    const s = getStrings().settings;
    const lists = this.lists ?? [];
    const unnamed = current.kind === "list" && !lists.some((l) => l.id === current.listId);
    select.replaceChildren(
      optionOf("home", s.feedHome),
      ...lists.map((l) => optionOf(`list:${l.id}`, format(s.feedList, { title: l.title }))),
      // The list in use, before (or without) an answer that names it: the choice must not look empty.
      ...(unnamed ? [optionOf(`list:${current.listId}`, format(s.feedList, { title: "…" }))] : []),
    );
    select.value = current.kind === "list" ? `list:${current.listId}` : "home";
  }

  private sources(v: SettingsValues): HTMLElement[] {
    const s = getStrings().settings;
    const find = this.leave("settings-sources", s.findSources, () => this.opts.onOpenSources());
    const count = settingRow(s.followed, "", find);
    count.id = "settings-followed";
    return [
      count,
      this.primaryRow(v),
      this.regionRow(v),
      leftOutRow(v.leftOut, (title, content) => this.openPicker(title, content)),
      this.hiddenSites(v),
    ];
  }

  /** The region set, and the button to a window with the search for it — and, once there is one, the outlets that are from there. */
  private regionRow(v: SettingsValues): HTMLElement {
    const s = getStrings();
    const value = el("p", "set__value");
    const sync = (): void => {
      value.textContent = v.region ? regionText(v.region) : s.settings.chosenNone;
    };
    sync();
    const choose = button("btn btn--soft", s.settings.choose, () => {
      const outlets = el("div", "region-outlets");
      const show = (): void => {
        outlets.hidden = v.region === null;
      };
      outlets.append(
        el("h3", "", s.settings.regional),
        el("p", "hint", s.settings.regionalHint),
        outletChecks("regional", v, (ids) => {
          v.regional = ids;
          void this.opts.onRegional(ids).then(() => this.say(s.settings.saved));
        }),
      );
      show();
      const gate = new PlaceGate();
      const picker = regionPicker("settings", v.region, v.weather.place?.name ?? "", this.opts, (now) => {
        v.region = now;
        sync();
        show();
      }, gate);
      this.openPicker(s.region.title, [el("p", "hint", s.region.hint), picker, outlets], gate);
    });
    choose.id = "settings-region";
    choose.setAttribute("aria-label", format(s.settings.chooseLabel, { name: s.region.title }));
    const row = settingRow(s.region.title, s.region.rowHint, choose);
    row.firstElementChild!.append(value);
    return row;
  }

  /** The chosen main sources, and the button to a window with all outlets to tick: for that, and as satire. */
  private primaryRow(v: SettingsValues): HTMLElement {
    const s = getStrings();
    const known = new Map(v.outlets.map((o) => [o.id, o.name]));
    const nameOf = (id: string): string => known.get(id) ?? id;
    const chosen = el("p", "set__value");
    const sync = (): void => {
      const satire = v.satire.map(nameOf);
      chosen.textContent = [v.primary.map(nameOf).join(", ") || s.settings.chosenNone, ...(satire.length > 0 ? [format(s.settings.satireNames, { names: satire.join(", ") })] : [])].join(" · ");
    };
    sync();
    const tick = (kind: "primary" | "satire", save: (ids: string[]) => Promise<void>): HTMLElement =>
      outletChecks(kind, v, (ids) => {
        v[kind] = ids;
        sync();
        void save(ids).then(() => this.say(s.settings.saved));
      });
    const choose = button("btn btn--soft", s.settings.choose, () => {
      const satire = el("div", "satire-outlets");
      satire.append(
        el("h3", "", s.settings.satire),
        el("p", "hint", s.settings.satireHint),
        tick("satire", (ids) => this.opts.onSatire(ids)),
      );
      this.openPicker(s.settings.primaryAndSatire, [el("h3", "", s.settings.primary), el("p", "hint", s.settings.primaryHint), tick("primary", (ids) => this.opts.onPrimary(ids)), satire]);
    });
    choose.id = "settings-primary";
    choose.setAttribute("aria-label", format(s.settings.chooseLabel, { name: s.settings.primaryAndSatire }));
    const row = settingRow(s.settings.primaryAndSatire, s.settings.primaryAndSatireHint, choose);
    row.firstElementChild!.append(chosen);
    return row;
  }

  private openPicker(title: string, content: HTMLElement[], gate: PlaceGate | null = null): void {
    this.pickGate = gate;
    this.picker.heading.textContent = title;
    this.picker.body.replaceChildren(...content);
    showOverlay(this.picker.dialog);
    this.picker.body.scrollTop = 0;
  }

  private hiddenSites(v: SettingsValues): HTMLElement {
    const s = getStrings().settings;
    const list = el("ul", "names");
    list.id = "settings-hidden";
    list.tabIndex = -1;
    const draw = (): void => {
      list.replaceChildren(
        ...v.hidden.map((site) => {
          const li = el("li", "");
          const again = button("btn btn--text", s.showAgain, () => {
            void this.opts.onShowAgain(site.id).then(() => {
              v.hidden = v.hidden.filter((h) => h !== site);
              draw();
              list.focus();
              this.say(s.saved);
            });
          });
          again.setAttribute("aria-label", format(s.showAgainLabel, { name: site.name }));
          const name = el("span", "", site.name);
          if (site.name !== site.id) name.append(el("small", "", site.id));
          li.append(name, again);
          return li;
        }),
        ...(v.hidden.length === 0 ? [el("li", "names__none", s.hiddenNone)] : []),
      );
    };
    draw();
    return settingRow(s.hidden, s.hiddenHint, list, true);
  }

  private topics(v: SettingsValues): HTMLElement[] {
    const s = getStrings().settings;
    return [
      settingRow(getStrings().interests.title, s.interestsHint, this.leave("settings-interests", s.openInterests, () => this.opts.onOpenInterests())),
      new HashtagSettings(v.hashtags, this.opts, (now) => (v.hashtags = now)).element,
    ];
  }

  private extras(v: SettingsValues): HTMLElement[] {
    const { reader, weather } = getStrings().startPage;
    return [
      ...(v.readerView === undefined
        ? []
        : [toggleRow("settings-reader", reader.label, v.readsInApp ? reader.hintApp : reader.hint, v.readerView, (on) => this.opts.onReaderView(on))]),
      settingRow(weather.title, weather.hint, weatherPicker("settings", v.weather, this.opts, (now) => (v.weather = now)), true),
    ];
  }

  private simple(v: SettingsValues): HTMLElement[] {
    const s = getStrings().settings;
    return [
      toggleRow("settings-simple", s.simple, s.simpleHint, v.simpleMode, (on) => {
        v.simpleMode = on;
        this.opts.onSimpleMode(on);
      }),
      settingRow(s.openSetup, s.openSetupHint, this.leave("settings-setup", s.openSetupButton, () => this.opts.onOpenSetup())),
    ];
  }

  private accountPage(): HTMLElement[] {
    const s = getStrings().settings;
    const out = this.leave("settings-logout", s.logout, () => this.opts.onLogout());
    out.classList.replace("btn--soft", "btn--alert");
    const row = settingRow(s.logout, format(s.logoutHint, { instance: this.opts.instance }), out);
    row.id = "settings-account";
    return [...(this.opts.transferSection ? [this.opts.transferSection] : []), row];
  }

  /** How many accounts are followed, and which one is signed in: good to know, no loss without. */
  private async fetchAccount(): Promise<void> {
    const s = getStrings().settings;
    const draw = (): void => {
      if (!this.account) return;
      const { acct, following } = this.account;
      this.pages.account.querySelector("#settings-account .hint")!.textContent = format(s.logoutHintAs, { instance: this.opts.instance, account: `@${acct.split("@")[0]}` });
      if (following !== null) this.pages.sources.querySelector("#settings-followed .set__name")!.textContent = plural(s.followedCount, following);
    };
    draw();
    try {
      this.account = await this.opts.loadAccount();
      draw();
    } catch (err) {
      log.debug("the account couldn't be asked for", err);
    }
  }

  /** A button that closes the settings and goes somewhere else. */
  private leave(id: string, label: string, go: () => void): HTMLButtonElement {
    const b = button("btn btn--soft", label, () => {
      this.close();
      go();
    });
    b.id = id;
    return b;
  }

  private say(text: string): void {
    this.note.textContent = text;
  }
}

// ---- shared with the setup checklist ---------------------------------------------------------

export function textSizeChoice(name: string, change: (size: Appearance["textSize"]) => void): HTMLElement {
  const s = getStrings().settings;
  const sizes = { normal: s.textSizeNormal, large: s.textSizeLarge, xlarge: s.textSizeXLarge };
  return choice(name, s.textSize, TEXT_SIZES.map((v) => [v, sizes[v]]), change);
}

/** What outlets can be ticked for: a head start (a few at most), the user's region, satire. */
type OutletKind = "primary" | "regional" | "satire";

/** Outlets to tick for one of these. */
export function outletChecks(kind: OutletKind, v: Pick<SettingsValues, "outlets" | OutletKind>, change: (ids: string[]) => void): HTMLElement {
  const s = getStrings().pick;
  const known = new Set(v.outlets.map((o) => o.id));
  // Chosen once, but not in the news at the moment: still there to be unticked.
  const offered = [...v[kind].filter((id) => !known.has(id)).map((id) => ({ id, name: id })), ...v.outlets];
  if (offered.length === 0) return el("p", "hint", s.empty);
  const max = kind === "primary" ? getConfig().ui.settings.maxPrimarySources : Infinity;
  return checkList(offered, v[kind], max, change);
}

/** The offered numbers, and the one set now if it isn't among them. */
function withCurrent(offered: readonly number[], current: number): number[] {
  return offered.includes(current) ? [...offered] : [current, ...offered];
}
