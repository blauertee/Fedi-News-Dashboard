import type { Shortcut } from "../startpage/shortcuts.js";
import { symbolOf } from "../startpage/shortcuts.js";
import type { WeatherDay, WeatherGlance } from "../startpage/weather/weather.js";
import type { DailyClip } from "../startpage/clip/dailyClip.js";
import { format, formatClock, formatPercent, formatTemperature, getStrings } from "../lang/Strings.js";
import { weatherSymbol } from "./weatherSymbols.js";
import { el } from "./dom.js";

/** Everything the strip shows, all of it from storage. */
export interface StartPageView {
  shortcuts: Shortcut[];
  weather: WeatherGlance | null;
  /** Where the weather attribution links to. */
  weatherSourceUrl: string;
  clip: DailyClip | null;
  /** A clip to offer because its outlet is followed, or null. */
  clipOffer: { id: string; title: string } | null;
  /** Show "Watch all" (the wall is showing its videos and there are several). */
  watchAll: boolean;
}

export interface StartPageStripOptions {
  onOpenShortcut(url: string): void;
  onPlayClip(clip: DailyClip): void;
  /** The answer to the offered clip: its id, or null for "No, thanks". */
  onAnswerClip(id: string | null): void;
  onWatchAll(): void;
  /** An outside link (the attribution) — through the platform `Opener`. */
  onOpenExternal(url: string): void;
}

/**
 * A plain bar between the header and the wall: shortcuts, weather, the daily
 * clip, "Watch all". Deliberately minimal — it proves the start-page services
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
    if (view.shortcuts.length > 0) parts.push(this.shortcuts(view.shortcuts));
    if (view.weather) parts.push(this.weather(view.weather, view.weatherSourceUrl));
    if (view.clip) parts.push(this.clip(view.clip));
    if (view.clipOffer) parts.push(this.offer(view.clipOffer));
    if (view.watchAll) {
      parts.push(button("btn btn--primary start-strip__watch-all", getStrings().video.playAll, () => this.opts.onWatchAll()));
    }
    this.element.replaceChildren(...parts);
    this.element.hidden = parts.length === 0;
  }

  private shortcuts(list: Shortcut[]): HTMLElement {
    const nav = el("nav", "start-strip__shortcuts");
    nav.setAttribute("aria-label", getStrings().startPage.shortcuts.title);
    for (const shortcut of list) {
      // A real link: the browser shows where it goes, and middle-click works.
      const link = el("a", "btn start-strip__shortcut");
      link.href = shortcut.url;
      link.dataset["url"] = shortcut.url;
      link.append(symbol(shortcut), el("span", "start-strip__shortcut-label", shortcut.label));
      link.addEventListener("click", (e) => {
        if (e.ctrlKey || e.metaKey || e.shiftKey) return; // the browser's own "open in a new tab"
        e.preventDefault(); // following the link itself would bypass the Opener
        this.opts.onOpenShortcut(shortcut.url);
      });
      nav.append(link);
    }
    return nav;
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

  private clip(clip: DailyClip): HTMLElement {
    const label = format(getStrings().startPage.clip.play, { title: clip.title, time: formatClock(clip.publishedAt) });
    const play = button("btn start-strip__clip", "", () => this.opts.onPlayClip(clip));
    if (clip.posterData) {
      const still = el("img", "start-strip__clip-still");
      still.alt = "";
      still.src = clip.posterData;
      play.append(still);
    }
    play.append(el("span", "", label));
    return play;
  }

  private offer(offer: { id: string; title: string }): HTMLElement {
    const s = getStrings().startPage.clip;
    const box = el("div", "start-strip__offer");
    box.append(
      el("p", "", format(s.offer, { title: offer.title })),
      button("btn btn--primary", s.offerYes, () => this.opts.onAnswerClip(offer.id)),
      button("btn", s.offerNo, () => this.opts.onAnswerClip(null)),
    );
    return box;
  }
}

function dayText(label: string, day: WeatherDay): string {
  const s = getStrings().startPage.weather;
  const range = format(s.range, { min: formatTemperature(day.min), max: formatTemperature(day.max) });
  const rain = day.precipitation === null ? "" : `, ${format(s.precipitation, { value: formatPercent(day.precipitation) })}`;
  return `${label}: ${weatherSymbol(day.condition)} ${range}${rain}`;
}

function symbol(shortcut: Shortcut): HTMLElement {
  if (!shortcut.symbol && shortcut.icon) {
    const img = el("img", "start-strip__symbol");
    img.alt = "";
    img.src = shortcut.icon;
    return img;
  }
  const text = el("span", "start-strip__symbol", symbolOf(shortcut));
  text.setAttribute("aria-hidden", "true");
  return text;
}

function button(className: string, label: string, onClick: () => void): HTMLButtonElement {
  const b = el("button", className, label);
  b.type = "button";
  b.addEventListener("click", onClick);
  return b;
}
