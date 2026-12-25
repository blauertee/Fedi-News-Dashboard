import type { Platform } from "./Bootstrap.js";
import type { NewsItem } from "../domain/models.js";
import { createStartPageServices, type StartPageServices } from "../startpage/services.js";
import { clipAsNewsItem } from "../startpage/clip/dailyClip.js";
import { fetchSiteIcon } from "../startpage/SiteIcon.js";
import type { ShortcutResult } from "../startpage/ShortcutStore.js";
import { StartPageStrip } from "../ui/StartPageStrip.js";
import { StartPageSettings } from "../ui/StartPageSettings.js";
import { getConfig } from "../config/Config.js";
import { getLocale } from "../lang/Strings.js";
import { createLogger } from "../util/log.js";

const log = createLogger("start-page");

export interface StartPageControllerDeps {
  platform: Platform;
  /** Play one item in the wall's video player. */
  play(item: NewsItem): void;
  /** Play these in order as a queue. */
  playAll(items: NewsItem[]): void;
  /** The videos the wall shows right now, in wall order; empty unless it is showing videos. */
  shownVideos(): NewsItem[];
  /** Domains of the wall's stories — evidence of which outlets are followed. */
  outletDomains(): Iterable<string>;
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
      onOpenShortcut: (url) => platform.opener.openHere(url),
      onPlayClip: (clip) => deps.play(clipAsNewsItem(clip)),
      onAnswerClip: (id) => void this.changed(this.services.clip.choose(id)),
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
    const { shortcuts, weather, clip } = this.services;
    try {
      const [list, glance, edition, offers] = await Promise.all([
        shortcuts.list(),
        weather.glance(),
        clip.current(),
        clip.offered({ outletDomains: this.deps.outletDomains() }),
      ]);
      this.strip.render({
        shortcuts: list,
        weather: glance,
        weatherSourceUrl: weather.attributionUrl,
        clip: edition,
        clipOffer: offers[0] ?? null,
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
    const { shortcuts, weather, clip, prefs, setup } = this.services;
    const { platform } = this.deps;
    const language = getLocale().split("-")[0]!;
    return new StartPageSettings({
      load: async () => ({
        shortcuts: await shortcuts.list(),
        weather: { state: await weather.state(), place: await prefs.weatherPlace() },
        clipId: (await clip.chosen())?.id ?? null,
        helperName: await prefs.helperName(),
        readerView: await prefs.readerView(),
      }),
      suggestions: getConfig().startPage.shortcuts.suggestions[language] ?? [],
      addShortcut: (input) => this.withIcon(shortcuts.add(input)),
      updateShortcut: (id, input) => this.withIcon(shortcuts.update(id, input)),
      removeShortcut: (id) => this.changed(shortcuts.remove(id)),
      moveShortcut: (id, index) => this.changed(shortcuts.move(id, index)),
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
      clips: clip.options(),
      chooseClip: (id) => this.changed(clip.choose(id)),
      setHelperName: async (name) => {
        const saved = await prefs.setHelperName(name);
        await setup.mark("helperName", saved ? "done" : "open");
        return saved;
      },
      readerViewAvailable: platform.readerView,
      setReaderView: (on) => prefs.setReaderView(on),
      onOpenExternal: (url) => platform.opener.open(url),
    }).element;
  }

  /** Save the shortcut at once; its icon follows when the site has answered. */
  private async withIcon(change: Promise<ShortcutResult>): Promise<ShortcutResult> {
    const result = await this.changed(change);
    if (!result.ok) return result;
    await this.services.setup.mark("shortcuts");
    const saved = result.list.find((s) => s.id === result.id);
    if (saved && !saved.icon && !saved.symbol) {
      void fetchSiteIcon(this.deps.platform.net, saved.url)
        .then((icon) => (icon ? this.changed(this.services.shortcuts.setIcon(saved.id, saved.url, icon)) : null))
        .catch((err) => log.info("no icon for the shortcut", String(err)));
    }
    return result;
  }

  /** After a stored change: show it here and in the other tabs. */
  private async changed<T>(change: Promise<T>): Promise<T> {
    const result = await change;
    await this.render();
    this.deps.onChanged();
    return result;
  }
}
