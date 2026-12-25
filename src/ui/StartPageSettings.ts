import type { WeatherPlace } from "../startpage/weather/weather.js";
import type { WeatherState } from "../startpage/weather/WeatherService.js";
import { getConfig } from "../config/Config.js";
import { format, getStrings } from "../lang/Strings.js";
import { createLogger } from "../util/log.js";
import { el } from "./dom.js";

const log = createLogger("settings-ui");

export interface StartPageSettingsState {
  weather: { state: WeatherState; place: WeatherPlace | null };
  helperName: string;
  readerView: boolean;
}

/** What the block can do; `app/StartPageController` implements it over the services. */
export interface StartPageSettingsOptions {
  load(): Promise<StartPageSettingsState>;
  /** Null: the person refused the browser's consent. Called straight from the click. */
  searchPlaces(query: string): Promise<WeatherPlace[] | null>;
  /** False: saved, but there is no forecast yet. */
  choosePlace(place: WeatherPlace): Promise<boolean>;
  allowWeather(): Promise<boolean>;
  turnWeatherOff(): Promise<void>;
  setHelperName(name: string): Promise<string>;
  /** False where articles can't open in a reader view: the switch isn't shown. */
  readerViewAvailable: boolean;
  setReaderView(on: boolean): Promise<void>;
}

/**
 * The "Start page" block in Settings, for the person setting the page up:
 * weather, reader view, whom to ask. Every change is
 * stored at once. Minimal on purpose (see `StartPageStrip`); the logic it calls
 * is all in `startpage/`.
 */
export class StartPageSettings {
  readonly element: HTMLElement;
  private readonly places = el("div", "start-settings__places");
  private readonly weatherNow = el("div", "start-settings__row");
  private readonly weatherNote = note();
  private readonly helperInput: HTMLInputElement;
  private readonly reader: HTMLInputElement;

  constructor(private readonly opts: StartPageSettingsOptions) {
    const s = getStrings().startPage;
    const cfg = getConfig().startPage;
    this.element = el("details", "settings__advanced start-settings");
    this.element.append(el("summary", "", s.heading));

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
    this.renderWeather(state.weather);
    this.reader.checked = state.readerView;
    if (document.activeElement !== this.helperInput) this.helperInput.value = state.helperName;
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
