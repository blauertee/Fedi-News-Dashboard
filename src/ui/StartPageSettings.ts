import type { Shortcut, ShortcutInput, ShortcutProblem } from "../startpage/shortcuts.js";
import type { ShortcutResult } from "../startpage/ShortcutStore.js";
import type { WeatherPlace } from "../startpage/weather/weather.js";
import type { WeatherState } from "../startpage/weather/WeatherService.js";
import type { ShortcutSuggestion } from "../config/Config.js";
import { getConfig } from "../config/Config.js";
import { format, getStrings, plural } from "../lang/Strings.js";
import { createLogger } from "../util/log.js";
import { el } from "./dom.js";

const log = createLogger("settings-ui");

export interface StartPageSettingsState {
  shortcuts: Shortcut[];
  weather: { state: WeatherState; place: WeatherPlace | null };
  clipId: string | null;
  /** A clip worth suggesting because its outlet is followed, while nothing was decided; or null. */
  clipSuggestion: { id: string; title: string } | null;
  helperName: string;
  readerView: boolean;
}

/** What the block can do; `app/StartPageController` implements it over the services. */
export interface StartPageSettingsOptions {
  load(): Promise<StartPageSettingsState>;
  suggestions: ShortcutSuggestion[];
  addShortcut(input: ShortcutInput): Promise<ShortcutResult>;
  updateShortcut(id: string, input: ShortcutInput): Promise<ShortcutResult>;
  removeShortcut(id: string): Promise<ShortcutResult>;
  moveShortcut(id: string, index: number): Promise<ShortcutResult>;
  /** Null: the person refused the browser's consent. Called straight from the click. */
  searchPlaces(query: string): Promise<WeatherPlace[] | null>;
  /** False: saved, but there is no forecast yet. */
  choosePlace(place: WeatherPlace): Promise<boolean>;
  allowWeather(): Promise<boolean>;
  turnWeatherOff(): Promise<void>;
  clips: { id: string; title: string; termsUrl: string }[];
  /** False: nothing to show (yet). */
  chooseClip(id: string | null): Promise<boolean>;
  setHelperName(name: string): Promise<string>;
  /** False where articles can't open in a reader view: the switch isn't shown. */
  readerViewAvailable: boolean;
  setReaderView(on: boolean): Promise<void>;
  onOpenExternal(url: string): void;
}

/**
 * The "Start page" block in Settings, for the person setting the page up: my
 * pages, weather, the daily clip, reader view, whom to ask. Every change is
 * stored at once. Minimal on purpose (see `StartPageStrip`); the logic it calls
 * is all in `startpage/`.
 */
export class StartPageSettings {
  readonly element: HTMLElement;
  private readonly list = el("ul", "start-settings__list");
  private readonly places = el("div", "start-settings__places");
  private readonly weatherNow = el("div", "start-settings__row");
  private readonly shortcutNote = note();
  private readonly weatherNote = note();
  private readonly nameInput: HTMLInputElement;
  private readonly addressInput: HTMLInputElement;
  private readonly symbolInput: HTMLInputElement;
  private readonly submit: HTMLButtonElement;
  private readonly cancel: HTMLButtonElement;
  private readonly clipSelect = el("select", "settings__input");
  private readonly clipSuggestion = el("div", "start-settings__row");
  private readonly clipNote = note();
  private readonly helperInput: HTMLInputElement;
  private readonly reader: HTMLInputElement;
  /** The shortcut being changed, or null while the form adds a new one. */
  private editing: string | null = null;

  constructor(private readonly opts: StartPageSettingsOptions) {
    const s = getStrings().startPage;
    const cfg = getConfig().startPage;
    this.element = el("details", "settings__advanced start-settings");
    this.element.append(el("summary", "", s.heading));

    // My pages
    this.nameInput = input("start-shortcut-name", cfg.shortcuts.maxLabelChars);
    this.addressInput = input("start-shortcut-url", cfg.shortcuts.maxUrlChars);
    this.addressInput.inputMode = "url";
    this.symbolInput = input("start-shortcut-symbol");
    this.submit = button(s.shortcuts.add, () => void this.saveShortcut(), "btn btn--primary");
    this.submit.id = "start-shortcut-add";
    this.cancel = button(s.shortcuts.cancel, () => this.edit(null));
    const suggestions = el("div", "start-settings__row");
    for (const it of opts.suggestions) {
      suggestions.append(button(format(s.shortcuts.suggest, { name: it.label }), () => void this.report(opts.addShortcut(it))));
    }
    onEnter([this.nameInput, this.addressInput, this.symbolInput], () => void this.saveShortcut());
    this.element.append(
      el("h3", "start-settings__heading", s.shortcuts.title),
      hint(s.shortcuts.hint),
      this.list,
      field(s.shortcuts.nameLabel, this.nameInput),
      field(s.shortcuts.addressLabel, this.addressInput),
      field(s.shortcuts.symbolLabel, this.symbolInput),
      row(this.submit, this.cancel),
      this.shortcutNote,
      ...(opts.suggestions.length > 0 ? [hint(s.shortcuts.suggestions), suggestions] : []),
    );

    // Weather
    const town = input("start-town", cfg.weather.maxNameChars);
    const search = (): void => this.searchTown(town.value);
    onEnter([town], search);
    const find = button(s.weather.search, search);
    find.id = "start-town-search";
    this.element.append(
      el("h3", "start-settings__heading", s.weather.title),
      hint(s.weather.hint),
      this.weatherNow,
      field(s.weather.townLabel, town),
      row(find),
      this.weatherNote,
      this.places,
    );

    // Daily clip
    this.clipSelect.id = "start-clip";
    this.clipSelect.append(option("", s.clip.off), ...opts.clips.map((c) => option(c.id, c.title)));
    this.clipSelect.addEventListener("change", () => void this.chooseClip(this.clipSelect.value || null));
    const terms = [...new Set(opts.clips.map((c) => c.termsUrl))].map((url) =>
      button(`${s.clip.terms} ↗`, () => opts.onOpenExternal(url), "btn btn--small"),
    );
    this.element.append(field(s.clip.title, this.clipSelect), this.clipSuggestion, this.clipNote, hint(s.clip.hint), row(...terms));

    // Reader view
    this.reader = el("input", "");
    this.reader.type = "checkbox";
    this.reader.id = "start-reader";
    this.reader.addEventListener("change", () => void this.opts.setReaderView(this.reader.checked));
    if (opts.readerViewAvailable) {
      const label = el("label", "settings__check");
      label.append(this.reader, el("span", "settings__label", s.reader.label));
      this.element.append(label, hint(s.reader.hint));
    }

    // Helper
    this.helperInput = input("start-helper", cfg.plainStatus.maxHelperNameChars);
    this.helperInput.addEventListener("change", () => {
      void this.opts.setHelperName(this.helperInput.value).then((saved) => (this.helperInput.value = saved));
    });
    onEnter([this.helperInput], () => this.helperInput.blur());
    this.element.append(field(s.helper.label, this.helperInput), hint(s.helper.hint));

    this.element.addEventListener("toggle", () => void this.refresh());
  }

  /** Show what is stored now. */
  async refresh(): Promise<void> {
    const state = await this.opts.load();
    this.renderShortcuts(state.shortcuts);
    this.renderWeather(state.weather);
    this.clipSelect.value = state.clipId ?? "";
    this.renderClipSuggestion(state.clipSuggestion);
    this.reader.checked = state.readerView;
    if (document.activeElement !== this.helperInput) this.helperInput.value = state.helperName;
    if (this.editing === null) this.edit(null);
  }

  private async chooseClip(id: string | null): Promise<void> {
    const s = getStrings().startPage;
    this.clipNote.textContent = "";
    this.renderClipSuggestion(null);
    const shown = await this.opts.chooseClip(id);
    this.clipNote.textContent = shown || !id ? s.saved : s.savedLater;
  }

  /** "Goes with the news here: …" with a button to switch it on. */
  private renderClipSuggestion(clip: StartPageSettingsState["clipSuggestion"]): void {
    const s = getStrings().startPage.clip;
    this.clipSuggestion.replaceChildren();
    if (!clip) return;
    this.clipSuggestion.append(
      hint(format(s.suggest, { title: clip.title })),
      button(s.turnOn, () => {
        this.clipSelect.value = clip.id;
        void this.chooseClip(clip.id);
      }),
    );
  }

  private renderShortcuts(list: Shortcut[]): void {
    const s = getStrings().startPage.shortcuts;
    this.list.replaceChildren(
      ...list.map((item, i) => {
        const action = (label: string, run: () => void, disabled = false): HTMLButtonElement => {
          const b = button(label, run, "btn btn--small");
          b.setAttribute("aria-label", format(s.actionFor, { action: label, name: item.label }));
          b.disabled = disabled;
          return b;
        };
        const li = el("li", "start-settings__row");
        li.append(
          el("span", "start-settings__name", item.label),
          action(s.moveUp, () => void this.report(this.opts.moveShortcut(item.id, i - 1)), i === 0),
          action(s.moveDown, () => void this.report(this.opts.moveShortcut(item.id, i + 1)), i === list.length - 1),
          action(s.edit, () => this.edit(item)),
          action(s.remove, () => void this.report(this.opts.removeShortcut(item.id))),
        );
        return li;
      }),
    );
  }

  /** Put a shortcut into the form to change it, or (null) make the form add a new one. */
  private edit(item: Shortcut | null): void {
    const s = getStrings().startPage.shortcuts;
    if (item || this.editing !== null) {
      this.nameInput.value = item?.label ?? "";
      this.addressInput.value = item?.url ?? "";
      this.symbolInput.value = item?.symbol ?? "";
    }
    this.editing = item?.id ?? null;
    this.submit.textContent = item ? s.save : s.add;
    this.cancel.hidden = item === null;
    if (item) this.nameInput.focus();
  }

  private async saveShortcut(): Promise<void> {
    const value: ShortcutInput = {
      label: this.nameInput.value,
      url: this.addressInput.value,
      symbol: this.symbolInput.value,
    };
    const id = this.editing;
    if (!(await this.report(id ? this.opts.updateShortcut(id, value) : this.opts.addShortcut(value)))) return;
    for (const field of [this.nameInput, this.addressInput, this.symbolInput]) field.value = "";
    this.edit(null);
  }

  /** Say what came of a change, and show the new list. */
  private async report(change: Promise<ShortcutResult>): Promise<boolean> {
    const result = await change;
    this.shortcutNote.textContent = result.ok ? getStrings().startPage.saved : problemText(result.problem);
    if (result.ok) this.renderShortcuts(result.list);
    else if (result.problem === "gone") await this.refresh();
    return result.ok;
  }

  private renderWeather({ state, place }: StartPageSettingsState["weather"]): void {
    const s = getStrings().startPage.weather;
    this.weatherNow.replaceChildren();
    if (state === "off" || !place) return;
    this.weatherNow.append(
      el("span", "start-settings__name", format(s.current, { place: placeText(place) })),
      button(s.turnOff, () => void this.opts.turnWeatherOff().then(() => this.refresh()), "btn btn--small"),
    );
    if (state !== "needsConsent") return;
    this.weatherNow.append(
      hint(s.needsConsent),
      button(s.allow, () => {
        // Straight into the request (user-gesture rule).
        void this.opts.allowWeather().then((ok) => {
          this.weatherNote.textContent = ok ? "" : s.declined;
          return this.refresh();
        });
      }),
    );
  }

  private searchTown(query: string): void {
    const s = getStrings().startPage.weather;
    // Straight into the search: the browser may have to ask for consent, which needs this click.
    const search = this.opts.searchPlaces(query);
    this.places.replaceChildren();
    this.weatherNote.textContent = s.searching;
    search.then(
      (found) => {
        this.weatherNote.textContent = found === null ? s.declined : found.length === 0 ? s.noMatch : s.choose;
        for (const place of found ?? []) this.places.append(button(placeText(place), () => void this.choose(place)));
      },
      (err) => {
        log.warn("town search failed", err);
        this.weatherNote.textContent = s.failed;
      },
    );
  }

  private async choose(place: WeatherPlace): Promise<void> {
    this.places.replaceChildren();
    const s = getStrings().startPage;
    this.weatherNote.textContent = (await this.opts.choosePlace(place)) ? s.saved : s.savedLater;
    await this.refresh();
  }
}

function problemText(problem: ShortcutProblem): string {
  const s = getStrings().startPage.shortcuts.problem;
  return problem === "full" ? plural(s.full, getConfig().startPage.shortcuts.maxShortcuts) : s[problem];
}

function placeText(place: WeatherPlace): string {
  return place.region ? `${place.name} (${place.region})` : place.name;
}

function input(id: string, maxLength?: number): HTMLInputElement {
  const i = el("input", "settings__input");
  i.id = id;
  i.type = "text";
  i.autocomplete = "off";
  if (maxLength !== undefined) i.maxLength = maxLength;
  return i;
}

function button(label: string, onClick: () => void, className = "btn"): HTMLButtonElement {
  const b = el("button", className, label);
  b.type = "button";
  b.addEventListener("click", onClick);
  return b;
}

function option(value: string, label: string): HTMLOptionElement {
  const o = el("option", "", label);
  o.value = value;
  return o;
}

function field(label: string, control: HTMLElement): HTMLElement {
  const f = el("label", "settings__field");
  f.append(el("span", "settings__label", label), control);
  return f;
}

function row(...children: HTMLElement[]): HTMLElement {
  const r = el("div", "start-settings__row");
  r.append(...children);
  return r;
}

function hint(text: string): HTMLElement {
  return el("p", "settings__hint", text);
}

function note(): HTMLElement {
  const n = el("p", "settings__hint start-settings__note");
  n.setAttribute("role", "status");
  return n;
}

/** Enter in one of these fields does `run` instead of submitting (closing) the Settings dialog. */
function onEnter(inputs: HTMLInputElement[], run: () => void): void {
  for (const i of inputs) {
    i.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || e.isComposing) return;
      e.preventDefault();
      run();
    });
  }
}
