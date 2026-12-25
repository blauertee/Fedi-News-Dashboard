import type { WeatherDay, WeatherGlance } from "../startpage/weather/weather.js";
import { format, formatPercent, formatTemperature, getStrings } from "../lang/Strings.js";
import { weatherSymbol } from "./weatherSymbols.js";
import { el } from "./dom.js";

/** Everything the strip shows, all of it from storage. */
export interface StartPageView {
  weather: WeatherGlance | null;
  /** Where the weather attribution links to. */
  weatherSourceUrl: string;
  /** Show "Watch all" (the wall is showing its videos and there are several). */
  watchAll: boolean;
}

export interface StartPageStripOptions {
  onWatchAll(): void;
  /** An outside link (the attribution) — through the platform `Opener`. */
  onOpenExternal(url: string): void;
}

/**
 * A plain bar between the header and the wall: weather and "Watch all". Deliberately minimal — it proves the start-page services
 * end to end; how they look on the page is the redesign's. Hidden while there
 * is nothing to show, so a page without any of it looks as before. Rendering
 * never causes a request: icons and stills are data URLs, symbols are text.
 */
export class StartPageStrip {
  readonly element: HTMLElement;

  constructor(private readonly opts: StartPageStripOptions) {
    this.element = el("section", "start-strip");
    this.element.hidden = true;
  }

  render(view: StartPageView): void {
    const parts: HTMLElement[] = [];
    if (view.weather) parts.push(this.weather(view.weather, view.weatherSourceUrl));
    if (view.watchAll) {
      parts.push(button("btn btn--primary start-strip__watch-all", getStrings().video.playAll, () => this.opts.onWatchAll()));
    }
    this.element.replaceChildren(...parts);
    this.element.hidden = parts.length === 0;
  }

  private weather(glance: WeatherGlance, sourceUrl: string): HTMLElement {
    const s = getStrings().startPage.weather;
    const box = el("div", "start-strip__weather");
    const now = glance.now;
    const headline = now
      ? `${weatherSymbol(now.condition, now.isDay)} ${glance.placeName}: ${formatTemperature(now.temperature)}, ${s.condition[now.condition]}`
      : glance.placeName;
    box.append(el("p", "start-strip__weather-now", headline));
    box.append(el("p", "start-strip__weather-day", dayText(s.today, glance.today)));
    if (glance.tomorrow) box.append(el("p", "start-strip__weather-day", dayText(s.tomorrow, glance.tomorrow)));
    const source = el("a", "start-strip__source", s.attribution);
    source.href = sourceUrl;
    source.addEventListener("click", (e) => {
      if (e.ctrlKey || e.metaKey || e.shiftKey) return;
      e.preventDefault();
      this.opts.onOpenExternal(sourceUrl);
    });
    box.append(source);
    return box;
  }

}

function dayText(label: string, day: WeatherDay): string {
  const s = getStrings().startPage.weather;
  const range = format(s.range, { min: formatTemperature(day.min), max: formatTemperature(day.max) });
  const rain = day.precipitation === null ? "" : `, ${format(s.precipitation, { value: formatPercent(day.precipitation) })}`;
  return `${label}: ${weatherSymbol(day.condition)} ${range}${rain}`;
}

function button(className: string, label: string, onClick: () => void): HTMLButtonElement {
  const b = el("button", className, label);
  b.type = "button";
  b.addEventListener("click", onClick);
  return b;
}
