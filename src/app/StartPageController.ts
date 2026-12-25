import type { Platform } from "./Bootstrap.js";
import type { NewsItem } from "../domain/models.js";
import { createStartPageServices, type StartPageServices } from "../startpage/services.js";
import { StartPageStrip } from "../ui/StartPageStrip.js";
import { StartPageSettings } from "../ui/StartPageSettings.js";
import { getLocale } from "../lang/Strings.js";
import { createLogger } from "../util/log.js";

const log = createLogger("start-page");

export interface StartPageControllerDeps {
  platform: Platform;
  /** Play these in order as a queue. */
  playAll(items: NewsItem[]): void;
  /** The videos the wall shows right now, in wall order; empty unless it is showing videos. */
  shownVideos(): NewsItem[];
  /** Something other tabs should show too has been stored. */
  onChanged(): void;
}

/**
 * Glue between the start page's services (`startpage/`), their minimal views
 * and the App. `render()` reads storage only; the network is touched by the
 * refresh cycle (`services.refresh`) and by explicit clicks in Settings.
 */
export class StartPageController {
  readonly services: StartPageServices;
  private readonly strip: StartPageStrip;

  constructor(root: HTMLElement, private readonly deps: StartPageControllerDeps) {
    const { platform } = deps;
    this.services = createStartPageServices(platform);
    this.strip = new StartPageStrip({
      onWatchAll: () => deps.playAll(deps.shownVideos()),
      onOpenExternal: (url) => platform.opener.open(url),
    });
    const wall = root.querySelector("#tile-wall");
    if (wall) wall.before(this.strip.element);
    else root.append(this.strip.element);
    void this.services.setup.mark("signedIn");
  }

  /** Show what is stored. Called at startup, after a refresh by anyone, and when the tab becomes visible. */
  async render(): Promise<void> {
    const { weather } = this.services;
    try {
      this.strip.render({
        weather: await weather.glance(),
        weatherSourceUrl: weather.attributionUrl,
        watchAll: this.deps.shownVideos().length > 1,
      });
    } catch (err) {
      log.warn("couldn't show the start page extras", err); // the news matter more
    }
  }

  /** Fetch what is due, outside a refresh cycle: after a first load, which already used the network. */
  async refresh(): Promise<void> {
    await this.services.refresh();
    await this.render();
  }

  /** The "Start page" block for the Settings dialog. */
  settingsSection(): HTMLElement {
    const { weather, prefs, setup } = this.services;
    const { platform } = this.deps;
    const language = getLocale().split("-")[0]!;
    return new StartPageSettings({
      load: async () => ({
        weather: { state: await weather.state(), place: await prefs.weatherPlace() },
        helperName: await prefs.helperName(),
        readerView: await prefs.readerView(),
      }),
      searchPlaces: (query) => weather.searchPlaces(query, language),
      choosePlace: async (place) => {
        const shown = await this.changed(weather.choosePlace(place));
        await setup.mark("town");
        return shown;
      },
      allowWeather: async () => {
        const allowed = await weather.requestConsent();
        if (allowed) await this.changed(weather.refreshIfDue());
        return allowed;
      },
      turnWeatherOff: () => this.changed(weather.turnOff()),
      setHelperName: async (name) => {
        const saved = await prefs.setHelperName(name);
        await setup.mark("helperName", saved ? "done" : "open");
        return saved;
      },
      readerViewAvailable: platform.readerView,
      setReaderView: (on) => prefs.setReaderView(on),
    }).element;
  }

  /** After a stored change: show it here and in the other tabs. */
  private async changed<T>(change: Promise<T>): Promise<T> {
    const result = await change;
    await this.render();
    this.deps.onChanged();
    return result;
  }
}
