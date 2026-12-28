import type { WeatherPlace } from "../startpage/weather/weather.js";
import type { WeatherState } from "../startpage/weather/WeatherService.js";
import { getConfig } from "../config/Config.js";
import { format, getStrings } from "../lang/Strings.js";
import { button, el } from "./dom.js";
import { textField } from "./formParts.js";
import { createLogger } from "../util/log.js";
import type { PlaceGate } from "./placeGate.js";

const log = createLogger("weather-ui");

export interface WeatherChoice {
  state: WeatherState;
  place: WeatherPlace | null;
}

export interface WeatherActions {
  weatherChoice(): Promise<WeatherChoice>;
  /** Null: the user refused the browser's consent. Called straight from the click. */
  searchPlaces(query: string): Promise<WeatherPlace[] | null>;
  /** False: saved, but there is no forecast yet. */
  choosePlace(place: WeatherPlace): Promise<boolean>;
  allowWeather(): Promise<boolean>;
  turnWeatherOff(): Promise<void>;
}

/**
 * The town the weather is shown for: the one chosen now, a search, and what it
 * found. Used in the settings and in the setup checklist; `prefix` keeps their ids apart.
 */
export function weatherPicker(prefix: string, initial: WeatherChoice, actions: WeatherActions, onChange: (c: WeatherChoice) => void = () => {}, gate?: PlaceGate): HTMLElement {
  const s = getStrings().startPage.weather;
  const now = el("div", "weather-now");
  const note = el("p", "hint");
  note.id = `${prefix}-weather-note`;
  note.setAttribute("role", "status");
  const places = el("div", "places");

  const draw = ({ state, place }: WeatherChoice): void => {
    now.replaceChildren();
    if (state === "off" || !place) return;
    const li = el("li", "");
    li.append(el("span", "", format(s.current, { place: placeText(place) })), button("btn btn--text", s.turnOff, () => void actions.turnWeatherOff().then(reload)));
    const list = el("ul", "names");
    list.append(li);
    now.append(list);
    if (state !== "needsConsent") return;
    now.append(
      el("p", "hint", s.needsConsent),
      button("btn btn--soft", s.allow, () => {
        // Straight into the request (user-gesture rule).
        void actions.allowWeather().then((ok) => {
          note.textContent = ok ? "" : s.declined;
          return reload();
        });
      }),
    );
  };
  const reload = async (): Promise<void> => {
    const choice = await actions.weatherChoice();
    draw(choice);
    onChange(choice);
  };

  const town = textField(`${prefix}-town`, s.townLabel, "", getConfig().startPage.weather.maxNameChars);
  town.placeholder = s.townLabel;
  const search = (pick = false): void => {
    // Straight into the search: the browser may have to ask for consent, which needs this click.
    const found = actions.searchPlaces(town.value);
    places.replaceChildren();
    note.textContent = s.searching;
    found.then(
      (list) => {
        note.textContent = list === null ? s.declined : list.length === 0 ? s.noMatch : pick ? s.pickOne : s.choose;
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
    town.value = ""; // what is in the field is never a chosen place
    town.focus(); // the button pressed is gone
    const { saved, savedLater } = getStrings().startPage;
    note.textContent = (await actions.choosePlace(place)) ? saved : savedLater;
    await reload();
  };
  town.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || e.isComposing) return;
    e.preventDefault();
    search();
  });
  gate?.attach(() => town.value, () => search(true));
  const find = button("btn btn--soft", s.search, () => search());
  find.id = `${prefix}-town-search`;
  const row = el("div", "town");
  row.append(town, find);

  draw(initial);
  const box = el("div", "weather-picker");
  box.append(now, row, note, places);
  return box;
}

export function placeText(place: WeatherPlace): string {
  return place.region ? `${place.name} (${place.region})` : place.name;
}
