import type { FeedSource, MastodonList } from "../mastodon/MastodonApi.js";
import type { WeatherPlace } from "../startpage/weather/weather.js";
import type { WeatherState } from "../startpage/weather/WeatherService.js";
import { TEXT_SIZES, THEMES, type Appearance } from "../app/AppearanceStore.js";
import { getConfig } from "../config/Config.js";
import { getStrings, format, plural } from "../lang/Strings.js";
import type { LocaleChoice } from "../lang/locale.js";
import { languageSelect, type LanguagePickerState } from "./languagePicker.js";
import { button, el } from "./dom.js";
import { createDialog, type DialogParts } from "./dialog.js";
import { icon } from "./icons.js";
import { createLogger } from "../util/log.js";
import { showOverlay } from "./overlays.js";

const log = createLogger("settings-ui");

/** An outlet as the lists offer it: its id there (a domain) and its name. */
export interface OutletChoice {
  id: string;
  name: string;
}

/** Everything the dialog shows; read anew on every `open`, so it is never stale. */
export interface SettingsValues {
  appearance: Appearance;
  simpleMode: boolean;
  helperName: string;
  feedSource: FeedSource;
  /** How far back the pool reaches, in hours. */
  hours: number;
  /** Minutes between two checks for news; 0 = only when asked. */
  refreshMinutes: number;
  /** Undefined where the build has no background refresh. */
  backgroundRefresh?: boolean;
  /** Undefined where articles can't open in a reader view. */
  readerView?: boolean;
  weather: { state: WeatherState; place: WeatherPlace | null };
  /** Outlets seen in the news, the most frequent first. */
  outlets: OutletChoice[];
  /** Outlet ids, most preferred first. */
  primary: string[];
  regional: string[];
  /** Domains the user hides. */
  hidden: OutletChoice[];
}

export interface SettingsDialogOptions {
  load(): Promise<SettingsValues>;
  instance: string;
  /**
   * The user's lists, offered as feed sources. Asked when the helper's part is
   * first shown (opening the page must cost no request), again if that failed.
   */
  loadLists(): Promise<MastodonList[]>;
  language: LanguagePickerState;
  onChangeLanguage(choice: LocaleChoice): void;
  onAppearance(appearance: Appearance): void;
  onSimpleMode(on: boolean): void;
  /** Saves the tidied name and returns it. */
  onHelperName(name: string): Promise<string>;
  onFeedSource(source: FeedSource): void;
  onHours(hours: number): void;
  onRefreshMinutes(minutes: number): void;
  onBackgroundRefresh(on: boolean): void;
  onReaderView(on: boolean): void;
  /** Null: the user refused the browser's consent. Called straight from the click. */
  searchPlaces(query: string): Promise<WeatherPlace[] | null>;
  /** False: saved, but there is no forecast yet. */
  choosePlace(place: WeatherPlace): Promise<boolean>;
  allowWeather(): Promise<boolean>;
  turnWeatherOff(): Promise<void>;
  onPrimary(ids: string[]): Promise<void>;
  onRegional(ids: string[]): Promise<void>;
  onShowAgain(id: string): Promise<void>;
  onOpenSources(): void;
  onOpenInterests(): void;
  onLogout(): void;
  /** The dialog closed: changes that need the pool rebuilt are applied once, here. */
  onClose(): void;
  /** "Back up the settings" (ui/ProfileTransferSection); absent where unsupported. */
  transferSection?: HTMLElement;
}

export type SettingsFocus = "hours" | "hidden";

/**
 * Settings in two parts. The first is for whoever reads the page: text size,
 * light or dark, whom to ask. The second, "For the helper", has everything else;
 * in simple mode it waits behind one button. Every change takes effect at once;
 * a changed source or time span when the dialog closes.
 */
export class SettingsDialog {
  private readonly parts: DialogParts;
  private readonly choices: { size: HTMLElement; theme: HTMLElement };
  private readonly helpText = el("p", "");
  private readonly toHelper: HTMLButtonElement;
  private readonly helperPart = el("div", "sets");
  private readonly note = el("p", "hint sets__note");
  private lists: MastodonList[] | null = null;
  private values: SettingsValues | null = null;

  constructor(
    root: HTMLElement,
    private readonly opts: SettingsDialogOptions,
  ) {
    const s = getStrings().settings;
    this.parts = createDialog(root, "settings-dialog", s.title);
    this.parts.dialog.classList.add("settings-dialog");
    const sizes = { normal: s.textSizeNormal, large: s.textSizeLarge, xlarge: s.textSizeXLarge };
    const themes = { auto: s.themeAuto, light: s.themeLight, dark: s.themeDark };
    this.choices = {
      size: choice("settings-size", s.textSize, TEXT_SIZES.map((v) => [v, sizes[v]]), (v) => this.look({ textSize: v })),
      theme: choice("settings-theme", s.theme, THEMES.map((v) => [v, themes[v]]), (v) => this.look({ theme: v })),
    };
    const help = el("div", "group");
    help.append(el("span", "group__label", s.help), this.helpText);
    this.toHelper = button("for-helper", "", () => this.showHelper());
    this.toHelper.id = "settings-for-helper";
    const label = el("span", "", s.forHelper);
    label.append(el("span", "", s.forHelperText));
    this.toHelper.append(label, icon("right"));
    this.note.setAttribute("role", "status");
    this.parts.body.append(this.choices.size, this.choices.theme, help, this.toHelper, this.helperPart);
    this.parts.dialog.addEventListener("close", () => this.opts.onClose());
  }

  /** `focus`: go straight to one of the helper's settings. */
  async open(focus?: SettingsFocus): Promise<void> {
    const values = await this.refresh();
    if (this.parts.dialog.open) return;
    showOverlay(this.parts.dialog);
    this.parts.body.scrollTop = 0;
    if (!values.simpleMode || focus) this.showHelper();
    if (!focus) return;
    const target = this.helperPart.querySelector<HTMLElement>(focus === "hours" ? "#settings-hours" : "#settings-hidden");
    target?.scrollIntoView({ block: "center" });
    target?.focus();
  }

  close(): void {
    this.parts.dialog.close();
  }

  private async refresh(): Promise<SettingsValues> {
    const s = getStrings().settings;
    const v = (this.values = await this.opts.load());
    check(this.choices.size, v.appearance.textSize);
    check(this.choices.theme, v.appearance.theme);
    this.helpText.textContent = v.helperName ? format(s.helpAsk, { helper: v.helperName }) : s.helpAskSomeone;
    this.helperPart.hidden = true;
    this.toHelper.hidden = false;
    this.note.textContent = "";
    return v;
  }

  private look(change: Partial<Appearance>): void {
    const values = this.values!;
    values.appearance = { ...values.appearance, ...change };
    this.opts.onAppearance(values.appearance);
  }

  private showHelper(): void {
    this.draw(this.values!);
    this.toHelper.hidden = true;
    this.helperPart.hidden = false;
    if (this.lists === null) void this.fetchLists();
  }

  // ---- the helper's part ---------------------------------------------------------------

  private draw(v: SettingsValues): void {
    const s = getStrings().settings;
    this.helperPart.replaceChildren(
      group(s.groups.news, ...this.news(v)),
      group(s.groups.sources, ...this.sources(v)),
      group(s.groups.extras, ...this.extras(v)),
      group(s.groups.simple, ...this.simple(v)),
      group(s.groups.language, this.language()),
      group(s.groups.account, ...(this.opts.transferSection ? [this.opts.transferSection] : []), this.logout()),
      this.note,
    );
  }

  private news(v: SettingsValues): HTMLElement[] {
    const s = getStrings().settings;
    const source = select("settings-feed-source", s.feedSource, [], "", (value) => {
      const next: FeedSource = value === "home" ? { kind: "home" } : { kind: "list", listId: value.slice("list:".length) };
      v.feedSource = next;
      this.opts.onFeedSource(next);
    });
    this.fillSources(source, v.feedSource);
    const { spanHours, refreshMinutes } = getConfig().ui.settings;
    const hours = select("settings-hours", s.span, withCurrent(spanHours, v.hours).map((n) => [String(n), plural(s.spanHours, n)]), String(v.hours), (value) => this.opts.onHours(Number(value)));
    const minutes = select(
      "settings-refresh",
      s.refresh,
      withCurrent(refreshMinutes, v.refreshMinutes).map((n) => [String(n), n > 0 ? plural(s.refreshMinutes, n) : s.refreshNever]),
      String(v.refreshMinutes),
      (value) => this.opts.onRefreshMinutes(Number(value)),
    );
    return [
      set(s.feedSource, s.feedSourceHint, source),
      set(s.span, s.spanHint, hours),
      set(s.refresh, s.refreshHint, minutes),
      ...(v.backgroundRefresh === undefined
        ? []
        : [toggle("settings-background", s.background, s.backgroundHint, v.backgroundRefresh, (on) => this.opts.onBackgroundRefresh(on))]),
    ];
  }

  private async fetchLists(): Promise<void> {
    const select = this.helperPart.querySelector<HTMLSelectElement>("#settings-feed-source");
    if (!select) return;
    this.lists = [];
    select.disabled = true;
    try {
      this.lists = await this.opts.loadLists();
      this.fillSources(select, this.values!.feedSource);
    } catch (err) {
      log.warn("lists fetch failed (only the home timeline is offered)", err);
      this.lists = null; // once more next time
    } finally {
      select.disabled = false;
    }
  }

  private fillSources(select: HTMLSelectElement, current: FeedSource): void {
    const s = getStrings().settings;
    select.replaceChildren(
      option("home", s.feedHome),
      ...(this.lists ?? []).map((l) => option(`list:${l.id}`, format(s.feedList, { title: l.title }))),
    );
    select.value = current.kind === "list" ? `list:${current.listId}` : "home";
  }

  private sources(v: SettingsValues): HTMLElement[] {
    const s = getStrings().settings;
    const leave = (id: string, label: string, go: () => void): HTMLButtonElement => {
      const b = button("btn btn--soft", label, () => {
        this.close();
        go();
      });
      b.id = id;
      return b;
    };
    const row = el("div", "btns");
    row.append(leave("settings-sources", s.findSources, () => this.opts.onOpenSources()), leave("settings-interests", s.openInterests, () => this.opts.onOpenInterests()));
    const max = getConfig().ui.settings.maxPrimarySources;
    return [
      row,
      this.picker("primary", s.primary, `${s.primaryHint} ${plural(s.pickLimit, max)}`, v, max, (ids) => this.opts.onPrimary(ids)),
      this.picker("regional", s.regional, s.regionalHint, v, Infinity, (ids) => this.opts.onRegional(ids)),
      this.hiddenSites(v),
    ];
  }

  /** Outlets to tick, folded under what is chosen now. The order of choosing is the order of preference. */
  private picker(
    kind: "primary" | "regional",
    name: string,
    hint: string,
    v: SettingsValues,
    max: number,
    save: (ids: string[]) => Promise<void>,
  ): HTMLElement {
    const s = getStrings().settings;
    const known = new Map(v.outlets.map((o) => [o.id, o.name]));
    const offered = [...v[kind].filter((id) => !known.has(id)).map((id) => ({ id, name: id })), ...v.outlets];
    const chosen = el("p", "set__value");
    const boxes: HTMLInputElement[] = [];
    const sync = (): void => {
      const ids = v[kind];
      chosen.textContent = ids.length > 0 ? ids.map((id) => known.get(id) ?? id).join(", ") : s.chosenNone;
      for (const b of boxes) b.disabled = !b.checked && ids.length >= max;
    };
    const list = el("div", "checks");
    for (const o of offered) {
      const box = el("input", "");
      box.type = "checkbox";
      box.value = o.id;
      box.checked = v[kind].includes(o.id);
      box.addEventListener("change", () => {
        v[kind] = box.checked ? [...v[kind], o.id] : v[kind].filter((id) => id !== o.id);
        sync();
        void save(v[kind]).then(() => this.say(s.saved));
      });
      boxes.push(box);
      const label = el("label", "check");
      label.append(box, el("span", "", o.name));
      list.append(label);
    }
    sync();
    const fold = el("details", "fold");
    fold.id = `settings-${kind}`;
    const summary = el("summary", "", s.choose);
    fold.append(summary, offered.length > 0 ? list : el("p", "hint", s.pickEmpty));
    const box = set(name, hint, fold, true);
    box.firstElementChild!.append(chosen);
    return box;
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
    return set(s.hidden, s.hiddenHint, list, true);
  }

  private extras(v: SettingsValues): HTMLElement[] {
    const { reader } = getStrings().startPage;
    return [
      ...(v.readerView === undefined
        ? []
        : [toggle("settings-reader", reader.label, reader.hint, v.readerView, (on) => this.opts.onReaderView(on))]),
      this.weather(v),
    ];
  }

  private weather(v: SettingsValues): HTMLElement {
    const s = getStrings().startPage.weather;
    const now = el("div", "weather-now");
    const note = el("p", "hint");
    note.id = "settings-weather-note";
    note.setAttribute("role", "status");
    const places = el("div", "places");
    const reload = async (): Promise<void> => {
      v.weather = (await this.opts.load()).weather;
      draw();
    };
    const draw = (): void => {
      now.replaceChildren();
      const { state, place } = v.weather;
      if (state === "off" || !place) return;
      const list = el("ul", "names");
      const li = el("li", "");
      li.append(el("span", "", format(s.current, { place: placeText(place) })), button("btn btn--text", s.turnOff, () => void this.opts.turnWeatherOff().then(reload)));
      list.append(li);
      now.append(list);
      if (state !== "needsConsent") return;
      now.append(
        el("p", "hint", s.needsConsent),
        button("btn btn--soft", s.allow, () => {
          // Straight into the request (user-gesture rule).
          void this.opts.allowWeather().then((ok) => {
            note.textContent = ok ? "" : s.declined;
            return reload();
          });
        }),
      );
    };
    const town = el("input", "input");
    town.id = "start-town";
    town.type = "text";
    town.autocomplete = "off";
    town.maxLength = getConfig().startPage.weather.maxNameChars;
    town.placeholder = s.townLabel;
    town.setAttribute("aria-label", s.townLabel);
    const search = (): void => {
      // Straight into the search: the browser may have to ask for consent, which needs this click.
      const found = this.opts.searchPlaces(town.value);
      places.replaceChildren();
      note.textContent = s.searching;
      found.then(
        (list) => {
          note.textContent = list === null ? s.declined : list.length === 0 ? s.noMatch : s.choose;
          places.append(...(list ?? []).map((p) => button("btn btn--soft", placeText(p), () => void choose(p))));
        },
        (err) => {
          log.warn("town search failed", err);
          note.textContent = s.failed;
        },
      );
    };
    const choose = async (place: WeatherPlace): Promise<void> => {
      places.replaceChildren();
      const { saved, savedLater } = getStrings().startPage;
      note.textContent = (await this.opts.choosePlace(place)) ? saved : savedLater;
      await reload();
    };
    town.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || e.isComposing) return;
      e.preventDefault();
      search();
    });
    const find = button("btn btn--soft", s.search, search);
    find.id = "start-town-search";
    const row = el("div", "town");
    row.append(town, find);
    draw();
    const control = el("div", "");
    control.append(now, row, note, places);
    return set(s.title, s.hint, control, true);
  }

  private simple(v: SettingsValues): HTMLElement[] {
    const s = getStrings().settings;
    const { helper } = getStrings().startPage;
    const name = el("input", "input");
    name.id = "start-helper";
    name.type = "text";
    name.autocomplete = "off";
    name.maxLength = getConfig().startPage.plainStatus.maxHelperNameChars;
    name.value = v.helperName;
    name.setAttribute("aria-label", helper.label);
    name.addEventListener("change", () => {
      void this.opts.onHelperName(name.value).then((saved) => {
        name.value = v.helperName = saved;
        this.helpText.textContent = saved ? format(s.helpAsk, { helper: saved }) : s.helpAskSomeone;
        this.say(s.saved);
      });
    });
    return [toggle("settings-simple", s.simple, s.simpleHint, v.simpleMode, (on) => this.opts.onSimpleMode(on)), set(helper.label, helper.hint, name)];
  }

  private language(): HTMLElement {
    const s = getStrings().language;
    const pick = languageSelect("settings-language", "input", this.opts.language);
    pick.setAttribute("aria-label", s.label);
    pick.addEventListener("change", () => this.opts.onChangeLanguage(pick.value));
    return set(s.label, s.hint, pick);
  }

  private logout(): HTMLElement {
    const s = getStrings().settings;
    const out = button("btn btn--alert", s.logout, () => {
      this.close();
      this.opts.onLogout();
    });
    out.id = "settings-logout";
    return set(s.logout, format(s.logoutHint, { instance: this.opts.instance }), out);
  }

  private say(text: string): void {
    this.note.textContent = text;
  }
}

// ---- building blocks ------------------------------------------------------------------------

function group(title: string, ...content: HTMLElement[]): HTMLElement {
  const box = el("section", "sets__group");
  box.append(el("h3", "sets__title", title), ...content);
  return box;
}

/** One setting: what it is on the left, its control on the right (or below, when wide). */
function set(name: string, hint: string, control: HTMLElement, wide = false): HTMLElement {
  const box = el("div", `set${wide ? " set--wide" : ""}`);
  const text = el("div", "");
  text.append(el("p", "set__name", name), el("p", "hint", hint));
  const side = el("div", "set__control");
  side.append(control);
  box.append(text, side);
  return box;
}

function toggle(id: string, name: string, hint: string, on: boolean, change: (on: boolean) => void): HTMLElement {
  const input = el("input", "");
  input.id = id;
  input.type = "checkbox";
  input.setAttribute("role", "switch");
  input.setAttribute("aria-label", name);
  input.checked = on;
  input.addEventListener("change", () => change(input.checked));
  const label = el("label", "switch");
  label.append(input);
  const box = set(name, hint, label);
  box.classList.add("set--switch");
  return box;
}

/** One of a few, as real radio buttons. */
function choice<V extends string>(name: string, label: string, options: [V, string][], change: (value: V) => void): HTMLElement {
  const box = el("div", "group");
  const title = el("span", "group__label", label);
  title.id = `${name}-label`;
  const row = el("div", "choice");
  row.setAttribute("role", "radiogroup");
  row.setAttribute("aria-labelledby", title.id);
  for (const [value, text] of options) {
    const input = el("input", "");
    input.type = "radio";
    input.name = name;
    input.value = value;
    input.addEventListener("change", () => change(value));
    const option = el("label", "");
    option.append(input, el("span", "", text));
    row.append(option);
  }
  box.append(title, row);
  return box;
}

function check(choice: HTMLElement, value: string): void {
  for (const input of choice.querySelectorAll("input")) input.checked = input.value === value;
}

function select(id: string, label: string, options: [string, string][], value: string, change: (value: string) => void): HTMLSelectElement {
  const s = el("select", "input");
  s.id = id;
  s.setAttribute("aria-label", label);
  s.append(...options.map(([v, text]) => option(v, text)));
  s.value = value;
  s.addEventListener("change", () => change(s.value));
  return s;
}

function option(value: string, label: string): HTMLOptionElement {
  const o = el("option", "", label);
  o.value = value;
  return o;
}

/** The offered numbers, and the one set now if it isn't among them. */
function withCurrent(offered: readonly number[], current: number): number[] {
  return offered.includes(current) ? [...offered] : [current, ...offered];
}

function placeText(place: WeatherPlace): string {
  return place.region ? `${place.name} (${place.region})` : place.name;
}
