import type { WeatherGlance } from "../startpage/weather/weather.js";
import { format, formatDay, getStrings } from "../lang/Strings.js";
import { button, el } from "./dom.js";
import { glanceText } from "./weatherText.js";
import { weatherSymbol } from "./weatherSymbols.js";

/**
 * The head of a new tab, where a browser's own has its logo: the day, and the weather if there
 * is any — its symbol beside, place and temperature below. With weather all of it is one
 * button to the weather view, as the glance in the full page's top line is; without, just the
 * date. Both are equally high, so nothing below moves when the weather comes or goes.
 */
export class NewTabHead {
  readonly element = el("div", "head wrap");
  /** What the button does; there is nothing to show before the news are there (`FrontPage`). */
  onOpenWeather: () => void = () => {};
  /** Stays the same element when the weather changes: the focus comes back to it. */
  private readonly toWeather = button("head__weather", "", () => this.onOpenWeather());
  private glance: WeatherGlance | null = null;
  private day = "";

  constructor() {
    this.toWeather.id = "weather-btn";
    this.toWeather.setAttribute("aria-haspopup", "dialog");
    this.draw();
  }

  setWeather(glance: WeatherGlance | null): void {
    if (JSON.stringify(glance) === JSON.stringify(this.glance)) return;
    this.glance = glance;
    this.draw();
  }

  /** Say today's date, if the day has changed since. */
  keepDate(now = Date.now()): void {
    if (this.day !== formatDay(now)) this.draw(now);
  }

  private draw(now = Date.now()): void {
    this.day = formatDay(now);
    const { glance, toWeather } = this;
    if (!glance) return this.element.replaceChildren(el("p", "head__date", this.day));
    const text = glanceText(glance);
    const words = el("span", "head__words");
    const below = el("span", "head__now", text.now);
    if (text.next) below.append(el("span", "head__next", ` · ${text.next}`));
    words.append(el("span", "head__date", this.day), below);
    toWeather.replaceChildren(weatherSymbol(text.condition, text.isDay), words);
    toWeather.title = getStrings().startPage.weather.attribution;
    toWeather.setAttribute("aria-label", format(getStrings().weather.open, { place: glance.placeName, summary: `${this.day} · ${text.summary}` }));
    if (toWeather.parentElement !== this.element) this.element.replaceChildren(toWeather);
  }
}
