import type { DayView, ForecastView, PartView } from "../startpage/weather/forecastView.js";
import { shownChance } from "../startpage/weather/weather.js";
import { format, formatDegrees, formatPercent, formatTime, getStrings } from "../lang/Strings.js";
import { button, el, link } from "./dom.js";
import { createDialog, type DialogParts } from "./dialog.js";
import { icon } from "./icons.js";
import { showOverlay } from "./overlays.js";
import { weatherSymbol } from "./weatherSymbols.js";
import { asOf, conditionWord, dayName, outlookText, partName } from "./weatherText.js";

export interface WeatherDialogOptions {
  onOpenExternal(url: string): void;
  /** To the town in the settings. */
  onChangeTown(): void;
}

/**
 * What a click on the weather in the top line shows: now, the next parts of the
 * day, the coming days, and one sentence. Drawn from what is given, once: it asks
 * nobody, and doesn't change while it is open.
 */
export class WeatherDialog {
  private readonly parts: DialogParts;

  constructor(
    root: HTMLElement,
    private readonly opts: WeatherDialogOptions,
  ) {
    this.parts = createDialog(root, "weather-dialog", "", { size: "xl" });
  }

  /** `sourceUrl`: where the data is from. `simple`: without the way to the settings. */
  open(v: ForecastView, sourceUrl: string | null, simple: boolean): void {
    const { dialog, heading, body } = this.parts;
    heading.textContent = format(getStrings().weather.title, { place: v.placeName });
    const box = el("div", "weather");
    box.append(this.today(v), this.days(v.days), this.foot(v, sourceUrl, simple));
    body.replaceChildren(box);
    showOverlay(dialog);
    body.scrollTop = 0; // only now: closed, it has no place to go back to
  }

  private today(v: ForecastView): HTMLElement {
    const s = getStrings().weather;
    const box = el("section", "weather__today");
    if (v.now) {
      const { temperature, condition, isDay, feelsLike } = v.now;
      const now = el("p", "weather__now");
      const words = el("span", "weather__words");
      words.append(el("b", "", conditionWord(condition, isDay)));
      if (feelsLike !== null) words.append(el("span", "", format(s.feelsLike, { temperature: formatDegrees(feelsLike) })));
      now.append(weatherSymbol(condition, isDay), el("span", "weather__degrees", formatDegrees(temperature)), words);
      box.append(now);
    }
    if (v.outlook) box.append(el("p", "weather__outlook", outlookText(v.outlook)));
    if (v.timeZone) box.append(el("p", "hint", format(s.localTime, { time: formatTime(Date.now(), v.timeZone) })));
    if (v.parts.length > 0) {
      const list = el("ul", "parts");
      list.setAttribute("aria-label", s.partsLabel);
      list.append(...v.parts.map(part));
      box.append(list);
    }
    box.hidden = box.childElementCount === 0;
    return box;
  }

  private days(days: readonly DayView[]): HTMLElement {
    const list = el("ul", "days");
    list.setAttribute("aria-label", getStrings().weather.daysLabel);
    list.append(...days.map(day));
    return list;
  }

  private foot(v: ForecastView, sourceUrl: string | null, simple: boolean): HTMLElement {
    const s = getStrings();
    const foot = el("div", "weather__foot");
    const note = v.isOld ? s.weather.old : v.isPartial ? s.weather.partial : null;
    if (note) foot.append(el("p", "weather__note", note));
    foot.append(el("span", "", asOf(v.fetchedAt, Date.now())));
    if (sourceUrl) {
      const source = link("", sourceUrl, () => this.opts.onOpenExternal(sourceUrl));
      source.textContent = s.startPage.weather.attribution;
      foot.append(source);
    }
    if (!simple) {
      const change = button("btn btn--text", s.weather.changeTown, () => {
        this.parts.dialog.close();
        this.opts.onChangeTown();
      });
      foot.append(change);
    }
    return foot;
  }
}

function part(p: PartView): HTMLElement {
  const li = el("li", "");
  li.append(el("span", "parts__name", partName(p)), ...depicted(p.condition, p.isDay), el("b", "", formatDegrees(p.temperature)), ...rain(p.precipitation));
  return li;
}

function day(d: DayView): HTMLElement {
  const s = getStrings().weather;
  const li = el("li", "");
  const degrees = (tag: "b" | "span", className: string, temperature: number, label: string): HTMLElement => {
    const said = formatDegrees(temperature);
    const e = el(tag, className);
    const shown = el("span", "", said);
    shown.setAttribute("aria-hidden", "true");
    e.append(shown, el("span", "vh", format(label, { temperature: said })));
    return e;
  };
  li.append(el("span", "days__name", dayName(d)), ...depicted(d.condition, true), ...chances(d), degrees("b", "days__high", d.max, s.high), degrees("span", "days__low", d.min, s.low));
  return li;
}

/** The symbol, and its word for those who don't see it. */
function depicted(...[condition, isDay]: Parameters<typeof weatherSymbol>): (Element)[] {
  return [weatherSymbol(condition, isDay), el("span", "vh", conditionWord(condition, isDay))];
}

/** By day, and at night if that is another matter: one below the other. */
function chances(d: DayView): HTMLElement[] {
  const both = [...rain(d.precipitation), ...rain(d.night, true)];
  if (both.length === 0) return [];
  const box = el("span", "days__rain");
  box.append(...both);
  return [box];
}

function rain(precipitation: number | null, atNight = false): HTMLElement[] {
  const chance = shownChance(precipitation);
  if (chance === null) return [];
  const s = getStrings().weather;
  const percent = { chance: formatPercent(chance) };
  const said = format(atNight ? s.rainChanceNight : s.rainChance, percent);
  const e = el("span", "chance");
  const shown = el("span", "", atNight ? format(s.atNight, percent) : percent.chance);
  shown.setAttribute("aria-hidden", "true");
  e.title = said;
  e.append(icon("drop"), shown, el("span", "vh", said));
  return [e];
}
