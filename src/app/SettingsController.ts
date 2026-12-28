import type { Platform } from "./Bootstrap.js";
import type { SettingsStore } from "./SettingsStore.js";
import type { BlockedOutletStore } from "./BlockedOutletStore.js";
import type { StorySteering } from "./StorySteering.js";
import type { StoryLanguageStore } from "./StoryLanguageStore.js";
import type { PageGate } from "./loadStoryGate.js";
import { SharedPostsStore } from "./SharedPostsStore.js";
import { SourceBook } from "../sources/SourceBook.js";
import { leftOut } from "../sources/leftOut.js";
import type { NewsItem } from "../domain/models.js";
import type { MastodonList } from "../mastodon/MastodonApi.js";
import type { StartPageServices } from "../startpage/services.js";
import type { SetupStep } from "../startpage/SetupStore.js";
import type { LanguagePickerState } from "../ui/languagePicker.js";
import type { LocaleChoice } from "../lang/locale.js";
import { AppearanceStore, applyAppearance } from "./AppearanceStore.js";
import { ExplainSwitch } from "./ExplainSwitch.js";
import { loadOutletLists, primarySources, regionalOutlets, SatireSources } from "./OutletListStore.js";
import { matchesOutlet } from "../pipeline/outletIdentity.js";
import { outletNames } from "../pipeline/outletName.js";
import { SettingsDialog, type OutletChoice, type SettingsActions, type SettingsFocus, type SettingsValues, type SignedInAccount } from "../ui/SettingsDialog.js";
import type { LanguageStory } from "../ui/LanguageSettings.js";
import { getLocale } from "../lang/Strings.js";
import { isItemExpired } from "../util/age.js";
import type { HashtagFeature } from "./HashtagFeature.js";
import { attempt } from "../util/attempt.js";
import { createLogger } from "../util/log.js";

const log = createLogger("settings");
const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

export interface SettingsDeps {
  platform: Platform;
  settings: SettingsStore;
  services: StartPageServices;
  hashtags: HashtagFeature;
  blockedOutlets: BlockedOutletStore;
  steering: StorySteering;
  languages: StoryLanguageStore;
  sources: PageGate;
  instance: string;
  /** The news as they are now: where the outlets to choose from are taken from. */
  items(): readonly NewsItem[];
  loadLists(): Promise<MastodonList[]>;
  loadAccount(): Promise<SignedInAccount>;
  language: LanguagePickerState;
  transferSection?: HTMLElement;
  onChangeLanguage(choice: LocaleChoice): void;
  /** The refresh interval changed. */
  onInterval(): void;
  /** The feed source or the time span changed: the pool must be rebuilt. */
  onRebuild(): void;
  /** The languages of stories or the rule for boosts changed (stored): the current edition may show what it no longer should. */
  onOutdated(): Promise<void>;
  /** …and nobody is choosing any more: time for another one. */
  onRenew(): void;
  /** The region was set or cleared, or there is news of its places (stored). */
  onRegion(): void;
  /** Weather, simple mode, "Explain the ranking" or what a new tab has above the news changed (stored). `simple`: the page's menus change too. */
  onStartPage(what: "weather" | "simple" | "explain" | "newTab"): void;
  onOpenRanking(): void;
  onBackgroundOff(): void;
  onOpenSources(): void;
  onOpenInterests(): void;
  onOpenSetup(): void;
  onLogout(): void;
}

/**
 * Settings: reads what the dialog shows, stores what it changes, and tells the App
 * what follows from it. A changed source or time span is announced once, when the
 * dialog closes and its writes are done.
 */
export class SettingsController {
  /** The part the setup checklist uses too. */
  readonly actions: SettingsActions;
  private readonly dialog: SettingsDialog;
  private readonly appearance: AppearanceStore;
  private readonly explain: ExplainSwitch;
  /** Writes in flight — awaited before a rebuild reads the settings. */
  private writes: Promise<unknown> = Promise.resolve();
  private rebuild = false;
  private renew = false;
  /** What is ticked as satire, to tell what the user changes. */
  private satire: readonly string[] = [];

  constructor(
    root: HTMLElement,
    private readonly deps: SettingsDeps,
  ) {
    const { platform, settings, services } = deps;
    const { weather, region, prefs, setup } = services;
    const { storage } = platform;
    this.appearance = new AppearanceStore(storage);
    this.explain = new ExplainSwitch(storage);
    // One of each for all clicks: a store lines up its own writes, not another's.
    const [primary, regional, satire] = [primarySources(storage), regionalOutlets(storage), new SatireSources(storage)];
    const mark = async (step: SetupStep, done = true): Promise<void> => {
      await attempt("note a setup step", setup.mark(step, done ? "done" : "open"));
    };
    /** Where stories stand changes: the edition is made anew when the settings close, however soon that is. */
    const regionChanged = async (change: Promise<void>, is: boolean): Promise<void> => {
      this.renew = true;
      await this.write(change.then(() => deps.onOutdated()));
      await mark("region", is);
    };
    this.actions = {
      ...deps.hashtags.actions,
      browserPages: platform.browserPages,
      load: () => this.load(),
      loadAccount: () => deps.loadAccount(),
      onAppearance: (look) => {
        applyAppearance(look);
        void this.write(this.appearance.save(look));
        void mark("textSize");
      },
      onSimpleMode: (on) => {
        void this.write(prefs.setSimpleMode(on)).then(() => deps.onStartPage("simple"));
        void mark("simpleMode", on);
      },
      onBackgroundRefresh: (on) => {
        void this.write(settings.setBackgroundRefresh(on));
        if (!on) deps.onBackgroundOff();
      },
      onReaderView: (on) => void this.write(prefs.setReaderView(on)),
      onNewTabSearch: (on) => void this.write(prefs.setNewTabSearch(on)).then(() => deps.onStartPage("newTab")),
      onNewTabSites: async (on) => {
        const { topSites } = platform;
        // Straight from the click, before anything is awaited: only then the browser asks.
        const allowed = on ? (await attempt("ask for the most visited sites", topSites!.request())) === true : false;
        // Asked and refused, nothing is decided; switched off, the permission goes back as well.
        if (allowed || !on) await this.write(prefs.setNewTabSites(allowed));
        if (!on) await attempt("give a permission back", topSites!.giveBack());
        deps.onStartPage("newTab");
        return allowed;
      },
      weatherChoice: () => this.weather(),
      searchPlaces: (query) => weather.searchPlaces(query, getLocale().split("-")[0]!),
      choosePlace: async (place) => {
        const shown = await this.write(weather.choosePlace(place));
        deps.onStartPage("weather");
        await mark("town");
        return shown === true;
      },
      allowWeather: async () => {
        const allowed = await weather.requestConsent();
        if (allowed) await weather.refreshIfDue();
        deps.onStartPage("weather");
        return allowed;
      },
      turnWeatherOff: async () => {
        await this.write(weather.turnOff());
        deps.onStartPage("weather");
      },
      onLanguages: async (allowed) => {
        this.renew = true;
        await this.write(deps.languages.save(allowed).then(() => deps.onOutdated()));
        await mark("languages");
      },
      onSharedPosts: async (choice) => {
        this.renew = true;
        await this.write(new SharedPostsStore(storage).save(choice).then(() => deps.onOutdated()));
        await mark("sharedPosts");
      },
      onPrimary: async (ids) => {
        await this.write(primary.replace(ids));
        await mark("primarySources", ids.length > 0);
      },
      onRegional: async (ids) => {
        this.renew = true;
        await this.write(regional.replace(ids).then(() => deps.onOutdated()));
      },
      onSatire: async (ids) => {
        const was = this.satire;
        this.satire = ids;
        // Said at once, and all of it one write: whoever closes the settings right after the click gets the edition made with it.
        this.renew = true;
        // The next edition marks the stories that are here already, too (`EditionDesk`).
        await this.write(satire.say(ids.filter((id) => !was.includes(id)), was.filter((id) => !ids.includes(id))).then(() => deps.onOutdated()));
      },
      region: () => region.region(),
      searchRegion: (query) => region.search(query, getLocale().split("-")[0]!),
      chooseRegion: async (match) => {
        await regionChanged(region.save(match), true);
        // Not among the writes: closing the settings, leaving the setup or signing out would wait for Wikidata.
        const fetching = attempt("fetch the region's places", region.fetchPlaces(match));
        deps.onRegion();
        const complete = (await fetching) === true;
        // Closed meanwhile, there is an edition without them: the page offers another, and the next one opened has it.
        if (complete) await regionChanged(Promise.resolve(), true);
        deps.onRegion();
        return complete;
      },
      regionNeedsConsent: () => region.needsConsent(),
      allowRegion: async () => {
        const allowed = await region.allow();
        if (allowed) await regionChanged(Promise.resolve(), true).then(() => deps.onRegion());
        return allowed;
      },
      regionPlaces: () => region.places(),
      clearRegion: () => regionChanged(region.clear(), false).then(() => deps.onRegion()),
      onOpenSources: () => deps.onOpenSources(),
    };
    this.dialog = new SettingsDialog(root, {
      ...this.actions,
      instance: deps.instance,
      loadLists: () => deps.loadLists(),
      language: deps.language,
      onChangeLanguage: (choice) => deps.onChangeLanguage(choice),
      onFeedSource: (source) => {
        this.rebuild = true;
        void this.write(settings.setFeedSource(source));
      },
      onHours: (hours) => {
        if (hours * HOUR_MS === settings.feedKnobs.MIN_TIME_WINDOW_MS) return;
        this.rebuild = true;
        void this.write(settings.setMinTimeWindowMs(hours * HOUR_MS));
      },
      onRefreshMinutes: (minutes) => void this.write(settings.setRefreshIntervalMs(minutes * MINUTE_MS)).then(() => deps.onInterval()),
      onShowAgain: async (id) => {
        await this.write(deps.blockedOutlets.unblock(id));
        deps.steering.blocked.delete(id);
      },
      onExplainRanking: (on) => void this.write(this.explain.set(on)).then(() => deps.onStartPage("explain")),
      onOpenRanking: () => deps.onOpenRanking(),
      onOpenSetup: () => deps.onOpenSetup(),
      onOpenInterests: () => deps.onOpenInterests(),
      onLogout: () => deps.onLogout(),
      onClose: () => {
        const { rebuild, renew } = this;
        this.rebuild = this.renew = false;
        if (rebuild || renew) void this.settled().then(() => (rebuild ? deps.onRebuild() : deps.onRenew()));
      },
      ...(deps.transferSection ? { transferSection: deps.transferSection } : {}),
    });
  }

  open(focus?: SettingsFocus): void {
    this.dialog.open(focus).catch((err) => log.error("couldn't open the settings", err));
  }

  /** Every change made so far is stored. */
  async settled(): Promise<void> {
    await this.writes;
  }

  /** Whether a rebuild is still waiting for the dialog to close; takes it over from the dialog. */
  takeRebuild(): boolean {
    const pending = this.rebuild;
    this.rebuild = false;
    return pending;
  }

  private async load(): Promise<SettingsValues> {
    const { platform, settings, services, blockedOutlets, languages } = this.deps;
    const { prefs } = services;
    const { storage } = platform;
    const items = this.deps.items();
    const nameOf = outletNames(items);
    const [marked, lists] = await Promise.all([new SatireSources(storage).marked.list(), loadOutletLists(storage)]);
    const known = outletsIn(items.filter((i) => matchesOutlet({ domain: i.outletDomain, accounts: [] }, lists.satire) && !matchesOutlet({ domain: i.outletDomain, accounts: [] }, lists.notSatire)));
    // Not what somebody said is none, though Discover has marked it since: it isn't treated as satire either.
    this.satire = [...new Set([...marked.filter((id) => !lists.notSatire.has(id)), ...known.map((o) => o.id)])];
    const { webSearch, topSites } = platform;
    const [appearance, simpleMode, readerView, weather, region, primary, regional, blocked, hashtags, allowed, gate, explainRanking, book, newTabSearch, newTabSites] = await Promise.all([
      this.appearance.load(),
      prefs.simpleMode(),
      prefs.readerView(),
      this.weather(),
      services.region.region(),
      primarySources(storage).list(),
      regionalOutlets(storage).list(),
      blockedOutlets.getBlocked(),
      this.deps.hashtags.controller.state(),
      languages.load(),
      this.deps.sources.load(),
      this.explain.isOn(),
      SourceBook.open(storage),
      prefs.newTabSearch(),
      topSites?.granted().then(async (granted) => granted && (await prefs.newTabSites()) === true),
    ]);
    return {
      appearance,
      simpleMode,
      feedSource: settings.feedSource,
      hours: settings.feedKnobs.MIN_TIME_WINDOW_MS / HOUR_MS,
      refreshMinutes: Math.round(settings.progressiveKnobs.REFRESH_INTERVAL_MS / MINUTE_MS),
      ...(platform.backgroundRefresh ? { backgroundRefresh: settings.backgroundRefresh } : {}),
      ...(platform.readerView ? { readerView, readsInApp: platform.readerView === "app" } : {}),
      ...(webSearch && topSites ? { newTab: { search: newTabSearch, sites: newTabSites === true } } : {}),
      weather,
      region,
      explainRanking,
      languages: { allowed: allowed && [...allowed], stories: this.stories(items) },
      sharedPosts: gate.mode,
      leftOut: leftOut(items.filter((i) => !isItemExpired(i)), gate, book.linking(settings.feedKnobs.MIN_TIME_WINDOW_MS)),
      // Main and regional sources to choose from: newsrooms, not every website somebody once boosted.
      outlets: outletsIn(items.filter((i) => gate.problem(i) === null)),
      primary,
      regional,
      satire: [...this.satire],
      hashtags,
      hidden: [...blocked].sort().map((id) => ({ id, name: nameOf({ outletDomain: id }) })),
    };
  }

  /** The stories a new edition could have if any language would do, newest first. */
  private stories(items: readonly NewsItem[]): LanguageStory[] {
    const nameOf = outletNames(items);
    return items
      .filter((i) => !isItemExpired(i) && !this.deps.steering.excludes(i) && !this.deps.sources.hides(i))
      .sort((a, b) => Date.parse(b.sourcePostCreatedAt) - Date.parse(a.sourcePostCreatedAt))
      .map((i) => ({ title: i.title, outlet: nameOf(i), lang: i.lang ?? null }));
  }

  private async weather(): Promise<SettingsValues["weather"]> {
    const { prefs, weather } = this.deps.services;
    const [state, place] = await Promise.all([weather.state(), prefs.weatherPlace()]);
    return { state, place };
  }

  private write<T>(change: Promise<T>): Promise<T | undefined> {
    const done = attempt("store a setting", change);
    this.writes = Promise.all([this.writes, done]);
    return done;
  }
}

/** The outlets among `items` by name, each with the domain the lists know it by. */
export function outletsIn(items: readonly NewsItem[]): OutletChoice[] {
  const nameOf = outletNames(items);
  const byDomain = new Map(items.map((i) => [i.outletDomain, nameOf(i)]));
  return [...byDomain].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
}
