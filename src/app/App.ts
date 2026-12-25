import type { Platform } from "./Bootstrap.js";
import type { AuthFlow } from "../auth/AuthFlow.js";
import { OAuthClient } from "../auth/OAuthClient.js";
import { MastodonApi } from "../mastodon/MastodonApi.js";
import { TopicStore } from "../topics/TopicStore.js";
import { CooccurrenceStore } from "../topics/CooccurrenceStore.js";
import { InterestLearner } from "../topics/InterestLearner.js";
import { BlockedOutletStore } from "./BlockedOutletStore.js";
import { DismissedStore } from "./DismissedStore.js";
import { FediLogin } from "../ui/FediLogin.js";
import { Dashboard } from "../ui/Dashboard.js";
import { SettingsDialog, type SettingsValues } from "../ui/SettingsDialog.js";
import { InterestsDialog } from "../ui/InterestsDialog.js";
import { LogoutDialog } from "../ui/LogoutDialog.js";
import { ProfileTransferSection } from "../ui/ProfileTransferSection.js";
import { ProfileTransfer, type ImportPlan } from "./ProfileTransfer.js";
import { UpdatePill } from "../ui/UpdatePill.js";
import { StatusBar } from "../ui/StatusBar.js";
import { HostAccessBanner } from "../ui/HostAccessBanner.js";
import { VideoPlayerDialog } from "../ui/VideoPlayerDialog.js";
import { WallFilterControl } from "../ui/WallFilterControl.js";
import { WallFilterStore } from "./WallFilterStore.js";
import { isExtension } from "../platform/ext/webext.js";
import { errorText } from "../ui/statusText.js";
import { SettingsStore } from "./SettingsStore.js";
import { FeedRefresher } from "./FeedRefresher.js";
import { StatsUpdater } from "./StatsUpdater.js";
import { WallCacheStore } from "./WallCacheStore.js";
import { RefreshScheduler, type SchedulerEvent } from "./RefreshScheduler.js";
import { fillPool, runRefreshCycle, type RefreshCycleDeps } from "./RefreshCycle.js";
import { REFRESH_LOCK, WALL_CHANNEL, type WallMessage } from "./RefreshProtocol.js";
import type { TabChannel } from "../platform/sync/TabChannel.js";
import { withDeadline, throwIfAborted } from "../platform/sync/Deadline.js";
import { toAppError, retryAtOf, type AppError } from "../platform/net/NetErrors.js";
import { getConfig } from "../config/Config.js";
import { getStrings, getLocale, format } from "../lang/Strings.js";
import { AUTO_LOCALE, browserLanguages, resolveLocale, type LocaleChoice } from "../lang/locale.js";
import type { LanguagePickerState } from "../ui/languagePicker.js";
import { LocaleStore } from "./LocaleStore.js";
import { DiscoverController } from "./DiscoverController.js";
import { DiscoverFlags } from "./DiscoverFlags.js";
import { SourceSeeder } from "./SourceSeeder.js";
import { StartPageController } from "./StartPageController.js";
import type { NewsItem } from "../domain/models.js";
import type { MastodonList } from "../mastodon/MastodonApi.js";
import { createLogger } from "../util/log.js";
import { debug, isDebugEnabled } from "../util/debug.js";

const HOUR_MS = 60 * 60 * 1000;

const log = createLogger("app");

/**
 * Application entry point. Owns the lifecycle (the platform is bootstrapped and
 * the locale loaded by `main.ts` before it is constructed): handle the OAuth
 * flow, and route to login or the tile wall — then keep the wall live
 * (scheduled + manual refresh, cross-tab results, "Load older", settings that
 * apply at once) and the header status honest about all of it.
 */
export class App {
  private readonly auth: OAuthClient;
  /** Target-specific OAuth redirect strategy (redirect vs launchWebAuthFlow). */
  private readonly authFlow: AuthFlow;
  private readonly settings: SettingsStore;
  /** Shared between the pipeline (writes the tree) and the Interests panel. */
  private readonly topicStore: TopicStore;
  /** Turns tile opens/dismissals into per-topic interest nudges. */
  private readonly learner: InterestLearner;
  /** Blocked outlet domains (PROFILE); also filters the pipeline. */
  private readonly blockedOutlets: BlockedOutletStore;
  /** Live snapshot of blocked domains for UI-side filtering (seed/append). */
  private blockedDomains = new Set<string>();
  /** Stories the user dismissed, in any tab (CACHE). */
  private readonly dismissed: DismissedStore;
  private readonly wallCache: WallCacheStore;
  private readonly scheduler: RefreshScheduler;
  /** Cross-tab refresh results (see RefreshProtocol). */
  private readonly wallChannel: TabChannel<WallMessage>;
  /** The last-refresh timestamp this tab's wall reflects (own refresh, a
   *  received broadcast, or a cache merge) — behind the persisted one means a
   *  result was missed and the wall cache should be merged. */
  private syncedAt = 0;
  /** Set once a run starts; read by the dev debug hook + refresh loop. */
  private dashboard?: Dashboard;
  private refresher?: FeedRefresher;
  private statsUpdater?: StatsUpdater;
  private status?: StatusBar;
  private settingsDialog?: SettingsDialog;
  /** The inline video player (one per page, outside the tile wall). */
  private player?: VideoPlayerDialog;
  private interestsDialog?: InterestsDialog;
  /** Discover (find + follow news sources); its panel is built on first open. */
  private discover?: DiscoverController;
  /** Shortcuts, weather and the daily clip (startpage/). */
  private startPage?: StartPageController;
  private instance = "";
  /** A "Load older" run is in flight in this tab. */
  private loadingOlder = false;
  /** The wall loaded (seeded or cold-loaded) and the scheduler owns refreshes. */
  private wallReady = false;
  /** Settings changed that only a wall rebuild applies (source / time span). */
  private rebuildPending = false;
  /** Settings writes in flight — awaited before a rebuild reads them. */
  private settingsWrites: Promise<void> = Promise.resolve();

  /** The user's language choice (PROFILE); changing it reloads the page. */
  private readonly localeStore: LocaleStore;

  constructor(
    private readonly root: HTMLElement,
    private readonly platform: Platform,
    /** The stored language choice this page was booted with. */
    private readonly localeChoice: LocaleChoice = AUTO_LOCALE,
  ) {
    this.localeStore = new LocaleStore(this.platform.storage);
    this.auth = new OAuthClient(this.platform.net, this.platform.storage);
    this.authFlow = this.platform.authFlow;
    this.settings = new SettingsStore(this.platform.storage);
    this.topicStore = new TopicStore(this.platform.storage);
    this.learner = new InterestLearner(
      this.topicStore,
      new CooccurrenceStore(this.platform.storage),
    );
    this.blockedOutlets = new BlockedOutletStore(this.platform.storage);
    this.dismissed = new DismissedStore(this.platform.storage);
    this.wallCache = new WallCacheStore(this.platform.storage);
    this.scheduler = new RefreshScheduler({
      locks: this.platform.locks,
      lastRefreshAt: () => this.wallCache.loadLastFetch(),
      onEvent: (event) => this.onSchedulerEvent(event),
    });
    this.wallChannel = this.platform.channel<WallMessage>(WALL_CHANNEL);
  }

  async start(): Promise<void> {
    log.info("app starting");
    this.applyShellStrings();
    this.installDebug();
    if (this.platform.hostAccess) {
      void new HostAccessBanner(this.root, this.platform.hostAccess).check();
    }

    // OAuth redirect return (dev page / standalone): exchange the `?code` for a
    // token, then clean the URL. The extension flow returns the code inline in
    // `beginLogin` instead, so `codeFromReturn` is null there. Without a login
    // in progress a code is a leftover (Android keeps reporting the link that
    // started the app; a bookmarked return address) and is ignored.
    let loginError: { error: AppError; instance: string } | null = null;
    const returned = await this.authFlow.codeFromReturn();
    const pending = returned && (await this.auth.pendingInstance());
    if (returned) {
      if (pending) {
        log.info("OAuth redirect detected; completing login");
        try {
          await this.auth.completeLogin(returned, this.authFlow.redirectUri());
        } catch (err) {
          log.error("completeLogin failed", err);
          // Don't land silently on the login screen: say what happened there.
          loginError = { error: toAppError(err), instance: pending };
        }
      }
      this.authFlow.clearReturn();
    }

    const session = await this.auth.currentSession();
    if (!session) {
      // A refresh still running while the user logged out may have saved its
      // wall after the wipe; the next account must not start with it.
      await this.platform.storage.wipeCache();
      const login = this.showLogin();
      if (loginError) {
        login.setStatus("error", errorText(loginError.error.kind, { instance: loginError.instance }).text);
      }
      return;
    }

    // Logged in: load the timeline into the tile wall.
    await this.runDashboard(session.instance);
  }

  /** Dev only: expose core services + live samples on window.__fedi. */
  private installDebug(): void {
    if (!isDebugEnabled()) return;
    debug.installWindowHook({
      storage: this.platform.storage,
      auth: this.auth,
      settings: this.settings,
      topicStore: this.topicStore,
      items: () => this.dashboard?.currentItems,
    });
  }

  /** Fill the static shell (language, document title, header, buttons) from the locale. */
  private applyShellStrings(): void {
    const s = getStrings().app;
    document.documentElement.lang = getLocale();
    document.title = s.documentTitle;
    const set = (selector: string, text: string): void => {
      const el = this.root.querySelector<HTMLElement>(selector);
      if (el) el.textContent = text;
    };
    set(".app__title", s.headerTitle);
    set("#discover-btn", s.discover);
    set("#interests-btn", s.interests);
    set("#settings-btn", s.settings);
    this.root.querySelector("#tile-wall")?.setAttribute("aria-label", s.wallAriaLabel);
  }

  /** The language selects' state: the stored choice and what "Automatic" gives today. */
  private languageState(): LanguagePickerState {
    const i18n = getConfig().i18n;
    return {
      choice: this.localeChoice,
      autoLocale: resolveLocale(AUTO_LOCALE, browserLanguages(), i18n),
      supported: i18n.supportedLocales,
    };
  }

  /**
   * A new language was picked (login screen or Settings): persist it and
   * reload, so every view — including ones built once at startup — comes up in
   * it. A feed-source / time-span change still waiting for the Settings dialog
   * to close would be lost with the reload, so its wall is dropped first and
   * the reloaded page builds it fresh.
   */
  private async changeLanguage(choice: LocaleChoice): Promise<void> {
    if (choice === this.localeChoice) return;
    await this.settingsWrites;
    if (this.rebuildPending) {
      this.rebuildPending = false;
      await this.platform.locks.run(REFRESH_LOCK, () => this.wallCache.clear());
    }
    await this.localeStore.save(choice);
    location.reload();
  }

  private showLogin(): FediLogin {
    log.info("no session; showing login");
    const login = new FediLogin(
      this.root,
      (instance) => void this.beginLogin(instance, login),
      { ...this.languageState(), onChange: (choice) => void this.changeLanguage(choice) },
      // The extension's page is the new-tab page, where the address bar must
      // keep the keyboard focus; elsewhere the instance field takes it.
      { autofocus: !isExtension() },
    );
    login.render();
    return login;
  }

  private async beginLogin(instance: string, login: FediLogin): Promise<void> {
    try {
      login.setStatus("pending", format(getStrings().login.connecting, { instance }));
      const url = await this.auth.beginLogin(instance, this.authFlow.redirectUri());
      // Dev page: navigates to the authorize page and never resolves (the code
      // arrives on reload via `start`). Extension: resolves with the answer.
      const answer = await this.authFlow.authorize(url);
      if (answer) {
        await this.auth.completeLogin(answer, this.authFlow.redirectUri());
        location.reload(); // re-boot with a fresh shell; `start` finds the session
      }
    } catch (err) {
      log.error("beginLogin failed", err);
      login.setStatus("error", errorText(toAppError(err).kind, { instance }).text);
    }
  }

  private async runDashboard(instance: string): Promise<void> {
    this.instance = instance;
    await this.settings.load();
    this.blockedDomains = await this.blockedOutlets.getBlocked();

    const bar = this.root.querySelector<HTMLElement>(".app__bar") ?? this.root;
    const status = new StatusBar(bar, {
      instance,
      onRefresh: () => void this.manualRefresh(),
      onSignIn: () => void this.signInAgain(),
    });
    this.status = status;
    this.installOnlineState();

    // Nothing here waits on the network: in the extension this page is the
    // browser's new-tab page, opened constantly, so the cached wall must paint
    // straight from storage, and the only requests are the ones the refresh
    // protocol decides on (the scheduler, below). A rejected token surfaces on
    // the first refresh ("Sign in again"); the user's lists, which only the
    // feed-source picker needs, are fetched when Settings is first opened.
    const api = new MastodonApi(this.platform.net, instance);
    const startPage = (this.startPage = new StartPageController(this.root, {
      platform: this.platform,
      play: (item) => this.player?.open(item),
      playAll: (items) => this.player?.openQueue(items),
      shownVideos: () => (filterControl.value === "videos" ? this.shownVideos() : []),
      outletDomains: () => (this.dashboard?.currentItems ?? []).map((i) => i.outletDomain),
      onChanged: () => this.wallChannel.post({ type: "startPage" }),
    }));
    this.installSettings(() => api.lists());
    this.installInterests();
    this.installDiscover(api);

    this.refresher = new FeedRefresher(this.platform, this.settings, this.topicStore, instance);
    this.statsUpdater = new StatsUpdater(this.platform, this.topicStore, instance);

    const prog = this.settings.progressiveKnobs;
    const pill = new UpdatePill(bar, { onApply: () => this.applyUpdates() });
    // The wall filter is a device preference (PROFILE); applying it needs no fetch.
    const filterStore = new WallFilterStore(this.platform.storage);
    const filter = await filterStore.load();
    const filterControl = new WallFilterControl(bar, filter, (next) => {
      this.dashboard?.setFilter(next);
      void startPage.render();
      void filterStore.save(next);
    });
    // Playing a video counts as opening it, exactly like opening an article.
    const player = new VideoPlayerDialog(this.root, {
      embeds: this.platform.embeds,
      onOpenExternal: (url) => this.platform.opener.open(url),
      onOpen: (item) => {
        item.read = true;
        void this.learner.reinforce(item.topics);
      },
      nextAfter: (item) => this.dashboard?.nextVideo(item.canonicalUrl) ?? null,
    });
    this.player = player;
    const dashboard = new Dashboard(this.root, {
      fraction: prog.FIRST_PAINT_FRACTION,
      reconcileMs: prog.RECONCILE_INTERVAL_MS,
      timeoutMs: getConfig().progressive.FIRST_PAINT_TIMEOUT_MS,
      onUpdates: (count) => (count === null ? pill.hide() : pill.show(count)),
      onItemsChanged: (items) => void this.wallCache.save(items),
      onOpen: (item) => void this.learner.reinforce(item.topics),
      canPlay: (item) => player.canPlay(item),
      onPlay: (item) => player.open(item),
      filter,
      onFilterChange: (next) => {
        filterControl.set(next);
        void startPage.render();
        void filterStore.save(next);
      },
      onOpenExternal: (url) => this.openStory(url),
      onNotInterested: (item) => void this.learner.devalue(item.topics),
      onNotInterestedTopic: (_item, topic) => void this.learner.devalueOne(topic),
      onDismissed: (url) => {
        void this.dismissed.add(url);
        this.wallChannel.post({ type: "dismissed", url });
      },
      onResetTopic: (topic) =>
        void this.topicStore.setInterest(topic, getConfig().ui.interests.neutral),
      onBlockOutlet: (item) => {
        this.blockedDomains.add(item.outletDomain);
        void this.blockedOutlets.block(item.outletDomain);
      },
      isBlocked: (domain) => this.blockedDomains.has(domain),
      onLoadOlder: () => void this.loadOlder(),
      onOpenSettings: () => this.openSettings("coverage"),
      onOpenInterests: () => void this.interestsDialog?.open(),
      onFindAccounts: () => this.discover?.open(),
      onUnblockAll: () => void this.unblockAll(),
      emptyContext: () => ({
        hours: Math.round(this.settings.feedKnobs.MIN_TIME_WINDOW_MS / HOUR_MS),
        list: this.settings.feedSource.kind === "list",
      }),
    });
    this.dashboard = dashboard;

    // Other tabs' refresh results: merge them instead of re-fetching.
    this.wallChannel.subscribe((msg) => this.onWallMessage(msg));
    // A tab that was frozen/discarded may have missed broadcasts: catch up from
    // the shared wall cache whenever it becomes visible again.
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) return;
      void this.syncFromCache();
      void startPage.render();
    });

    // Warm start: paint cached tiles (even day-old ones) instantly — no loading
    // screen. Whether we ALSO fetch now is the scheduler's call: only when the
    // refresh interval has elapsed since the last successful refresh by *any*
    // tab, so reloading or opening more tabs never re-hits the API more often
    // than the interval. Cold start (no cache) always fetches, under the
    // refresh lock so two tabs opened together don't both do it. Stale tiles
    // are pruned only once a refresh brings fresher content.
    dashboard.setDismissed(await this.dismissed.load());
    // From storage, and before the tiles, so they don't jump down afterwards.
    await startPage.render();
    const warm = await this.seedFromCache();
    if (warm) {
      status.setUpdatedAt(this.syncedAt || null);
      void startPage.render(); // once more: "Watch all" depends on the videos now shown
      dashboard.setOlderState({ exhausted: await this.refresher.olderExhausted() });
    } else if (!(await this.coldLoad())) {
      return; // the error card offers "Try again" / "Sign in again"
    }

    this.wallReady = true;
    void this.maybeOpenDiscover(!warm);
    await this.startScheduler();
    if (!warm) void this.completePool();
  }

  /**
   * Paint the shared wall cache, if it holds a wall — or the empty state, if a
   * refresh found nothing to show a moment ago: a feed without news must not
   * cost a full fetch in every new tab. The time is read before the wall:
   * writers save the wall first (RefreshProtocol), so a refresh landing between
   * the two reads leaves this tab behind — and merging later — not falsely current.
   */
  private async seedFromCache(): Promise<boolean> {
    const at = await this.wallCache.loadLastFetch();
    const cached = await this.wallCache.load();
    // Nothing saved (an update discarded the old wall) isn't "nothing to show".
    if (cached.length === 0 && !(this.isRecent(at) && (await this.wallCache.isSaved()))) return false;
    log.info("warm start from cache", { tiles: cached.length });
    this.dashboard!.seed(cached);
    this.syncedAt = at ?? 0;
    return true;
  }

  /** A story was clicked (or its post): articles go to the reader view where there is one. */
  private openStory(url: string): void {
    const item = this.dashboard?.currentItems.find((i) => i.canonicalUrl === url);
    if (item?.kind === "article") this.platform.opener.openArticle(url);
    else this.platform.opener.open(url);
  }

  /** The playable videos among the tiles on the wall, in wall order. */
  private shownVideos(): NewsItem[] {
    const dashboard = this.dashboard;
    const shown = dashboard?.visibleUrls() ?? new Set<string>();
    const videos: NewsItem[] = [];
    for (let v = dashboard?.nextVideo(""); v; v = dashboard?.nextVideo(v.canonicalUrl)) {
      if (shown.has(v.canonicalUrl)) videos.push(v);
    }
    return videos;
  }

  /** Whether a refresh at `at` is recent enough that opening the page needs no other. */
  private isRecent(at: number | null): boolean {
    // With periodic refresh off, the default interval still paces page openings.
    const interval =
      this.settings.progressiveKnobs.REFRESH_INTERVAL_MS ||
      getConfig().progressive.REFRESH_INTERVAL_MS;
    const age = at === null ? Infinity : Date.now() - at;
    return age >= 0 && age < interval;
  }

  /** Wire Discover: the header button and the empty state's "Find news accounts". */
  private installDiscover(api: MastodonApi): void {
    const discover = new DiscoverController({
      platform: this.platform,
      api,
      instance: this.instance,
      settings: this.settings,
      canFollow: () => this.auth.canFollow(),
      onAllowFollowing: () => this.allowFollowing(),
      onFollowed: (ids) => {
        void this.startPage?.services.setup.mark("sources");
        return this.seedFromFollowed(api, ids);
      },
    });
    this.discover = discover;
    this.root.querySelector<HTMLButtonElement>("#discover-btn")?.addEventListener("click", () => discover.open());
  }

  /**
   * Open Discover by itself when it helps: right after the "Allow following"
   * sign-in, or once per sign-in when the first load (no cache) found no news —
   * an account that follows no outlets yet. A warm start (the new-tab page)
   * never opens it, so it adds no requests there.
   */
  private async maybeOpenDiscover(coldStart: boolean): Promise<void> {
    const flags = new DiscoverFlags(this.platform.storage);
    if (await flags.takeResume()) {
      this.discover?.open();
      return;
    }
    if (!coldStart || !getConfig().ui.discover.firstRunAutoOpen) return;
    if ((this.dashboard?.currentItems.length ?? 0) > 0) return;
    if (await flags.takeFirstRun()) this.discover?.open();
  }

  /**
   * "Allow following": sign in again on the same instance asking for the
   * configured scopes (the app is re-registered if its old registration was
   * read-only). The profile, settings and wall stay; Discover reopens after.
   */
  private async allowFollowing(): Promise<void> {
    const flags = new DiscoverFlags(this.platform.storage);
    await flags.setResume();
    // Refused or closed: Discover is still open here, a later tab needn't open it.
    if (!(await this.signInAgain())) await flags.takeResume();
  }

  /**
   * Fill the wall from newly followed accounts' recent posts (their older posts
   * never reach the home timeline). Under the refresh lock and the task
   * deadline, like a refresh; the new tiles are saved and posted to the other
   * tabs as an append (`older` merges by `appendItems` there, which is exactly
   * this). Returns the ids it couldn't do yet.
   */
  private async seedFromFollowed(api: MastodonApi, ids: string[]): Promise<string[]> {
    let left = ids;
    const dashboard = this.dashboard;
    const refresher = this.refresher;
    if (!dashboard || !refresher || ids.length === 0) return left;
    this.status?.setRefreshing();
    try {
      await this.platform.locks.run(REFRESH_LOCK, () =>
        withDeadline(getConfig().refresh.scheduler.taskTimeoutMs, async (signal) => {
          // Another tab or the background may have refreshed while we waited:
          // saving our wall without its stories would lose them (as in `loadOlder`).
          await this.syncFromCache();
          const { items, left: rest } = await new SourceSeeder(api, refresher).seed(ids, dashboard.knownUrls());
          throwIfAborted(signal);
          left = rest;
          if (items.length === 0) return;
          dashboard.appendItems(items);
          await this.wallCache.save(dashboard.currentItems);
          this.wallChannel.post({ type: "older", items });
        }),
      );
      this.status?.finish(null);
    } catch (err) {
      log.warn("seeding the wall from new sources failed", err);
      this.status?.finish(toAppError(err));
    }
    return left;
  }

  /** Retry a failed first load; once it works, the scheduler takes over. */
  private async retryColdLoad(): Promise<void> {
    if (await this.coldLoad()) {
      this.wallReady = true;
      void this.maybeOpenDiscover(true);
      await this.startScheduler();
      void this.completePool();
    }
  }

  /**
   * First load with an empty cache: stream the most recent stories into the wall
   * (`completePool` adds the rest of the time span afterwards — unless there were
   * none, then it is searched here before the wall says "no news"). Held
   * under the refresh lock (waiting if needed); if another tab filled the cache
   * while we waited, paint that instead of fetching again. Not deadline-bound:
   * every request in it has its own timeout, so it always finishes. Returns
   * false (after showing a friendly error card) if it failed.
   */
  private async coldLoad(): Promise<boolean> {
    const dashboard = this.dashboard!;
    const refresher = this.refresher!;
    this.status?.setRefreshing();
    try {
      // Waiting (not `ifAvailable`) acquisition always ends up holding the lock.
      await this.platform.locks.run(REFRESH_LOCK, async () => {
        if (await this.seedFromCache()) return; // another tab loaded it while we waited
        await dashboard.load(refresher.stream({ delta: false }));
        await this.wallCache.save(dashboard.currentItems);
        await refresher.commitCursor();
        const at = Date.now();
        await this.wallCache.saveLastFetch(at);
        this.syncedAt = at;
        if (dashboard.currentItems.length === 0) await fillPool(this.cycleDeps(), dashboard);
      });
      void this.startPage?.refresh();
      this.status?.finish(null);
      this.status?.setUpdatedAt(this.syncedAt || null);
      dashboard.setOlderState({ exhausted: await refresher.olderExhausted() });
      return true;
    } catch (err) {
      log.error("cold load failed", err);
      const error = toAppError(err);
      if (this.isListGone(error)) {
        await this.settings.resetFeedSource();
        return this.coldLoad();
      }
      this.status?.finish(error);
      this.renderColdError(error);
      return false;
    }
  }

  /** What a refresh cycle works with in this tab. */
  private cycleDeps(): RefreshCycleDeps {
    return {
      refresher: this.refresher!,
      statsUpdater: this.statsUpdater!,
      wallCache: this.wallCache,
      channel: this.wallChannel,
      ...(this.startPage ? { startPage: this.startPage.services } : {}),
    };
  }

  /**
   * After a cold load: page back over the rest of the time span while the first
   * stories can already be read (`fillPool`). Under the refresh lock and the task
   * deadline, like a refresh. Quiet: it adds to the reserve, and if it fails or
   * the tab is closed the next refresh continues.
   */
  private async completePool(): Promise<void> {
    const dashboard = this.dashboard;
    if (!dashboard || !this.refresher) return;
    try {
      await this.platform.locks.run(REFRESH_LOCK, () =>
        withDeadline(getConfig().refresh.scheduler.taskTimeoutMs, async (signal) => {
          await this.syncFromCache();
          await fillPool(this.cycleDeps(), dashboard, { signal });
        }),
      );
      await this.syncOlderState();
    } catch (err) {
      log.warn("completing the time span failed", err);
    }
  }

  /**
   * The Mastodon list the feed shows was deleted (its timeline is a 404). Nothing
   * the user could retry: the feed goes back to everyone they follow.
   */
  private isListGone(error: AppError): boolean {
    return error.kind === "notFound" && this.settings.feedSource.kind === "list";
  }

  /** The wall couldn't load at all: a friendly card with the action that helps. */
  private renderColdError(error: AppError): void {
    const view = errorText(error.kind, { instance: this.instance, retryAt: retryAtOf(error) });
    const s = getStrings().errors;
    const actions =
      view.action === "signIn"
        ? [{ label: s.signInAgain, onClick: () => void this.signInAgain() }]
        : [
            { label: s.tryAgain, onClick: () => void this.retryColdLoad() },
          ];
    this.dashboard?.showError({ title: getStrings().app.timelineErrorTitle, text: view.text, actions });
  }

  /**
   * One background refresh (run by the scheduler under the cross-tab lock,
   * bounded by `refresh.scheduler.taskTimeoutMs`): `runRefreshCycle` — the
   * same cycle the extension background runs — on this tab's wall. Throws on
   * failure so the scheduler backs off; the cached wall stays up.
   */
  private async refreshFeed(signal?: AbortSignal): Promise<void> {
    const dashboard = this.dashboard;
    if (!dashboard || !this.refresher || !this.statsUpdater) return;
    // If another context refreshed and we missed its broadcast, adopt that
    // first so our known-URL set (and thus the delta handling) is current.
    await this.syncFromCache();
    const { at, newItems, requests } = await runRefreshCycle(
      this.cycleDeps(),
      dashboard,
      {
        ...(signal ? { signal } : {}),
        onProgress: (done, total) => this.status?.setRefreshing({ done, total }),
      },
    );
    this.syncedAt = at;
    await this.syncOlderState();
    this.status?.setUpdatedAt(at);
    log.info("refresh complete", { requests, new: newItems.length });
  }

  /**
   * A refresh — this tab's, another's, or the background's — may have left a
   * stretch for "Load older" to fetch, so "all caught up" no longer holds.
   */
  private async syncOlderState(): Promise<void> {
    if (!this.refresher) return;
    const exhausted = await this.refresher.olderExhausted();
    if (!this.loadingOlder) this.dashboard?.setOlderState({ exhausted });
  }

  /** Keep the header status in step with the scheduler's runs. */
  private onSchedulerEvent(event: SchedulerEvent): void {
    const status = this.status;
    if (!status) return;
    if (event.type === "started") {
      status.setRefreshing();
      return;
    }
    void this.startPage?.render(); // weather and clip come with the refresh, even a failed one
    if (event.outcome === "failed") {
      const error = toAppError(event.error);
      if (this.isListGone(error)) {
        void this.settings.resetFeedSource().then(() => this.rebuildWall());
        return;
      }
      // Offline explains itself (the status shows it); don't stack an error on it.
      status.finish(navigator.onLine === false ? null : error);
    } else {
      status.finish(null);
      if (event.outcome !== "ran") void this.syncFromCache();
    }
  }

  /** The header's refresh button (and "Try again"): through the lock, never twice. */
  private async manualRefresh(): Promise<void> {
    if (!this.dashboard) return;
    // No wall yet (the first load failed): retrying means loading it.
    if (!this.wallReady) return this.retryColdLoad();
    this.status?.setRefreshing();
    await this.scheduler.refreshNow();
  }

  /**
   * "Sign in again" (rejected token, or a new permission): re-run OAuth for the
   * same instance. True if it worked — the page is reloading then.
   */
  private async signInAgain(): Promise<boolean> {
    try {
      const url = await this.auth.beginLogin(this.instance, this.authFlow.redirectUri());
      const answer = await this.authFlow.authorize(url);
      if (!answer) return false;
      await this.auth.completeLogin(answer, this.authFlow.redirectUri());
      location.reload();
      return true;
    } catch (err) {
      log.error("sign-in again failed", err);
      this.status?.finish(toAppError(err));
      return false;
    }
  }

  /**
   * "Load older stories": page below the oldest status the wall covers, under
   * the refresh lock (waiting — it's a user action) and the same deadline as a
   * refresh. Results extend the wall at the bottom, are saved, and are posted
   * to the other tabs.
   */
  private async loadOlder(): Promise<void> {
    const dashboard = this.dashboard;
    const refresher = this.refresher;
    if (!dashboard || !refresher || this.loadingOlder) return;
    this.loadingOlder = true;
    dashboard.setOlderState({ loading: true });
    try {
      const result = await this.platform.locks.run(REFRESH_LOCK, () =>
        withDeadline(getConfig().refresh.scheduler.taskTimeoutMs, async (signal) => {
          // Another tab may have refreshed while we waited: saving our wall
          // without its stories would lose them.
          await this.syncFromCache();
          const older = await refresher.loadOlder(dashboard.currentItems);
          throwIfAborted(signal);
          dashboard.appendOlder(older.newItems);
          await this.wallCache.save(dashboard.currentItems);
          throwIfAborted(signal);
          await refresher.commitOlderCursor();
          if (older.newItems.length > 0) this.wallChannel.post({ type: "older", items: older.newItems });
          return older;
        }),
      );
      const older = result.acquired ? result.value : { newItems: [], exhausted: false };
      const found = older.newItems.length > 0;
      dashboard.setOlderState({
        loading: false,
        exhausted: older.exhausted,
        note: found || older.exhausted ? "" : getStrings().wallFooter.noneFound,
      });
    } catch (err) {
      log.warn("load older failed", err);
      const error = toAppError(err);
      dashboard.setOlderState({
        loading: false,
        note: errorText(error.kind, { instance: this.instance, retryAt: retryAtOf(error) }).text,
      });
    } finally {
      this.loadingOlder = false;
    }
  }

  /** Empty-state action: unblock every blocked website and bring their stories back. */
  private async unblockAll(): Promise<void> {
    for (const domain of [...this.blockedDomains]) await this.blockedOutlets.unblock(domain);
    this.blockedDomains.clear();
    this.dashboard?.mergeFrom(await this.wallCache.load());
    // Blocked in this visit: the saved wall no longer has them, a fetch does.
    if (this.dashboard?.currentItems.length === 0) await this.manualRefresh();
  }

  /** The update pill: scroll to the top and bring the wall up to date. */
  private applyUpdates(): void {
    const reduce =
      typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    window.scrollTo({ top: 0, behavior: reduce ? "auto" : "smooth" });
    this.dashboard?.applyLatest();
  }

  /** Cross-tab messages (see RefreshProtocol). */
  private onWallMessage(msg: WallMessage): void {
    const dashboard = this.dashboard;
    if (!dashboard) return;
    switch (msg.type) {
      case "refreshed":
        // Another tab finished a refresh: merge its delta (no network).
        if (msg.at === this.syncedAt) return; // already merged from the cache
        dashboard.applyUpdates(msg.updated);
        dashboard.appendItems(msg.newItems);
        if (msg.newItems.length > 0) dashboard.pruneExpired();
        this.syncedAt = msg.at;
        this.status?.setUpdatedAt(msg.at);
        this.status?.clearError();
        void this.syncOlderState();
        void this.startPage?.render();
        log.info("merged another context's refresh", { new: msg.newItems.length });
        return;
      case "startPage":
        void this.startPage?.render();
        return;
      case "older":
        dashboard.appendItems(msg.items); // backfilled: joins the reserve
        return;
      case "dismissed":
        dashboard.setDismissed([msg.url]);
        return;
      case "reset":
        void this.adoptRebuild();
        return;
      case "loggedOut":
      case "profileReplaced":
        this.player?.close();
        location.reload();
        return;
    }
  }

  /** If the shared cache reflects another refresh than this wall, merge it in. */
  private async syncFromCache(): Promise<void> {
    const dashboard = this.dashboard;
    if (!dashboard) return;
    const at = await this.wallCache.loadLastFetch();
    // Different, not later: a corrected clock can take the time backwards.
    if (at == null || at === this.syncedAt) return;
    dashboard.mergeFrom(await this.wallCache.load());
    this.syncedAt = at;
    this.status?.setUpdatedAt(at);
    this.status?.clearError();
    await this.syncOlderState();
    log.info("merged a newer wall from the cache");
  }

  /**
   * (Re)start the periodic refresh from the current saved interval. The
   * scheduler checks right away and refreshes only if the interval has elapsed
   * since the last successful refresh by any tab. With refresh disabled
   * (interval 0) the wall is still refreshed on open, unless that just happened.
   */
  private async startScheduler(): Promise<void> {
    const interval = this.settings.progressiveKnobs.REFRESH_INTERVAL_MS;
    const task = (signal: AbortSignal): Promise<void> => this.refreshFeed(signal);
    if (interval <= 0) {
      await this.scheduler.start(0, task); // registers the task for the manual button
      if (!this.isRecent(await this.wallCache.loadLastFetch())) await this.scheduler.runNow(task);
      return;
    }
    await this.scheduler.start(interval, task);
  }

  /** Online/offline: show it, and catch up as soon as the connection is back. */
  private installOnlineState(): void {
    const update = (): void => {
      const offline = navigator.onLine === false;
      this.status?.setOffline(offline);
      if (!offline && this.dashboard) {
        this.scheduler.resetBackoff();
        void this.scheduler.check();
      }
    };
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    this.status?.setOffline(navigator.onLine === false);
  }

  /**
   * Rebuild the wall from scratch for the current feed source / time span —
   * what a source or time-span change needs (the old items and both cursors
   * belong to the old feed). Under the refresh lock: clear the cache, tell the
   * other tabs (they re-seed once the lock frees), then cold-load.
   */
  private async rebuildWall(): Promise<void> {
    const dashboard = this.dashboard;
    const refresher = this.refresher;
    if (!dashboard || !refresher) return;
    log.info("settings changed; rebuilding the wall");
    this.player?.close();
    this.scheduler.stop();
    this.wallReady = false;
    this.status?.setRefreshing();
    try {
      await this.platform.locks.run(REFRESH_LOCK, async () => {
        await this.wallCache.clear();
        this.wallChannel.post({ type: "reset" });
        dashboard.reset();
        await dashboard.load(refresher.stream({ delta: false }));
        await this.wallCache.save(dashboard.currentItems);
        await refresher.commitCursor();
        const at = Date.now();
        await this.wallCache.saveLastFetch(at);
        this.syncedAt = at;
        if (dashboard.currentItems.length === 0) await fillPool(this.cycleDeps(), dashboard);
      });
      this.status?.finish(null);
      this.status?.setUpdatedAt(this.syncedAt);
      dashboard.setOlderState({ exhausted: await refresher.olderExhausted() });
    } catch (err) {
      log.error("rebuild failed", err);
      const error = toAppError(err);
      this.status?.finish(error);
      this.renderColdError(error);
      return;
    }
    this.wallReady = true;
    await this.startScheduler();
    void this.completePool();
  }

  /** Another tab rebuilt the wall: reload settings, re-seed from its result. */
  private async adoptRebuild(): Promise<void> {
    const dashboard = this.dashboard;
    if (!dashboard) return;
    log.info("another tab is rebuilding the wall; following");
    this.player?.close();
    this.scheduler.stop();
    await this.settings.load();
    dashboard.reset();
    await this.platform.locks.run(REFRESH_LOCK, async () => {
      dashboard.seed(await this.wallCache.load()); // empty: says so, instead of loading forever
      this.syncedAt = (await this.wallCache.loadLastFetch()) ?? 0;
    });
    this.status?.setUpdatedAt(this.syncedAt || null);
    await this.startScheduler();
  }

  /** The values the Settings dialog shows, from the live settings. */
  private settingsValues(): SettingsValues {
    const prog = this.settings.progressiveKnobs;
    return {
      minHours: this.settings.feedKnobs.MIN_TIME_WINDOW_MS / HOUR_MS,
      firstPaintPercent: Math.round(prog.FIRST_PAINT_FRACTION * 100),
      reconcileSeconds: Math.round(prog.RECONCILE_INTERVAL_MS / 1000),
      refreshMinutes: Math.round(prog.REFRESH_INTERVAL_MS / 60000),
      feedSource: this.settings.feedSource,
      ...(this.platform.backgroundRefresh ? { backgroundRefresh: this.settings.backgroundRefresh } : {}),
    };
  }

  private openSettings(focus?: "coverage"): void {
    this.settingsDialog?.open(this.settingsValues(), focus);
  }

  /**
   * Wire the header Settings button to a dialog holding settings + logout.
   * Every change applies at once: progressive knobs live, the refresh interval
   * by restarting the scheduler, and a feed-source or time-span change by
   * rebuilding the wall once the dialog closes (so several edits cost one).
   */
  private installSettings(loadLists: () => Promise<MastodonList[]>): void {
    const write = (p: Promise<void>): Promise<void> =>
      (this.settingsWrites = this.settingsWrites.then(() => p));
    const logout = new LogoutDialog(this.root, {
      instance: this.instance,
      onConfirm: (keep) => void this.handleLogout(keep),
    });
    const dialog = new SettingsDialog(this.root, {
      ...this.settingsValues(),
      loadLists,
      language: this.languageState(),
      onChangeLanguage: (choice) => void this.changeLanguage(choice),
      onChangeMinHours: (hours) => {
        if (hours * HOUR_MS === this.settings.feedKnobs.MIN_TIME_WINDOW_MS) return;
        this.rebuildPending = true;
        void write(this.settings.setMinTimeWindowMs(hours * HOUR_MS));
      },
      onChangeFirstPaintPercent: (percent) =>
        void write(this.settings.setFirstPaintFraction(percent / 100)).then(() =>
          this.dashboard?.updateOptions({ fraction: this.settings.progressiveKnobs.FIRST_PAINT_FRACTION }),
        ),
      onChangeReconcileSeconds: (seconds) =>
        void write(this.settings.setReconcileIntervalMs(seconds * 1000)).then(() =>
          this.dashboard?.updateOptions({
            reconcileMs: this.settings.progressiveKnobs.RECONCILE_INTERVAL_MS,
          }),
        ),
      onChangeRefreshMinutes: (minutes) =>
        void write(this.settings.setRefreshIntervalMs(minutes * 60000)).then(() =>
          this.startScheduler(),
        ),
      onChangeBackgroundRefresh: (enabled) => {
        void write(this.settings.setBackgroundRefresh(enabled));
        if (!enabled) this.wallChannel.post({ type: "stopBackground" });
      },
      onChangeFeedSource: (source) => {
        this.rebuildPending = true;
        void write(this.settings.setFeedSource(source));
      },
      onLogout: () => logout.open(),
      startPageSection: this.startPage?.settingsSection(),
      transferSection: this.transferSection(),
      onClose: () => {
        if (!this.rebuildPending) return;
        this.rebuildPending = false;
        void this.settingsWrites.then(() => this.rebuildWall());
      },
    });
    this.settingsDialog = dialog;
    this.root
      .querySelector<HTMLButtonElement>("#settings-btn")
      ?.addEventListener("click", () => this.openSettings());
  }

  /** The Settings block for saving / loading the profile, or none where files can't be handled (Android). */
  private transferSection(): HTMLElement | undefined {
    if (!this.platform.files.supported) return undefined;
    const transfer = new ProfileTransfer(this.platform.storage);
    return new ProfileTransferSection(this.root, {
      files: this.platform.files,
      exportFile: () => transfer.exportFile(),
      parse: (text) => transfer.parse(text),
      apply: (plan) => this.importProfile(transfer, plan),
    }).element;
  }

  /**
   * Replace the profile with a loaded file's (already validated and
   * confirmed). Under the refresh lock, so no refresh writes the topic tree
   * meanwhile; the wall cache is dropped too (it was ranked with the old
   * interests and time span), then every tab reloads with the new profile —
   * told while the lock is still held, so none starts a refresh with settings it
   * read before. If storing fails nothing changed and the scheduler resumes.
   */
  private async importProfile(transfer: ProfileTransfer, plan: ImportPlan): Promise<void> {
    await this.settingsWrites;
    this.scheduler.stop();
    try {
      await this.platform.locks.run(REFRESH_LOCK, async () => {
        await transfer.apply(plan);
        // The profile is in: from here on the import has succeeded, and a cache
        // that can't be cleared only means some old stories until they expire.
        await this.wallCache.clear().catch((err) => log.warn("wall cache not cleared", err));
        this.wallChannel.post({ type: "profileReplaced" });
      });
    } catch (err) {
      if (this.wallReady) void this.startScheduler();
      throw err;
    }
    this.rebuildPending = false; // the reload builds the wall afresh
    this.player?.close();
    this.dashboard?.stop();
    setTimeout(() => location.reload(), getConfig().profileTransfer.reloadDelayMs);
  }

  /** Wire the header Interests button to the topic-tree priority editor. */
  private installInterests(): void {
    const dialog = new InterestsDialog(this.root, {
      loadTree: () => this.topicStore.getTree(),
      onChangeInterest: (id, value) => void this.topicStore.setInterest(id, value),
      onToggleLock: (id, locked) => void this.topicStore.setLocked(id, locked),
    });
    this.interestsDialog = dialog;
    this.root
      .querySelector<HTMLButtonElement>("#interests-btn")
      ?.addEventListener("click", () => void dialog.open());
  }

  /**
   * Log out: revoke + wipe the session (token, cache). `keepProfile` keeps the
   * learned interests, blocked outlets and settings on this device (the feed
   * source resets to Home — a list belongs to the account); otherwise the
   * profile is wiped too. Every other tab reloads to the login screen.
   */
  private async handleLogout(keepProfile: boolean): Promise<void> {
    log.info("logging out", { keepProfile });
    this.player?.close();
    this.scheduler.stop();
    this.dashboard?.stop();
    this.wallChannel.post({ type: "stopBackground" });
    await this.auth.logout();
    if (keepProfile) {
      await this.settings.resetFeedSource();
      await this.startPage?.services.setup.resetAccountSteps();
    } else {
      await this.platform.storage.wipeProfile();
    }
    this.wallChannel.post({ type: "loggedOut" });
    location.reload(); // re-boot; `start` finds no session and shows login
  }
}
