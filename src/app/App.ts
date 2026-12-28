import type { Platform } from "./Bootstrap.js";
import type { AuthFlow } from "../auth/AuthFlow.js";
import { OAuthClient } from "../auth/OAuthClient.js";
import { MastodonApi } from "../mastodon/MastodonApi.js";
import { TopicStore } from "../topics/TopicStore.js";
import { CooccurrenceStore } from "../topics/CooccurrenceStore.js";
import { InterestLearner } from "../topics/InterestLearner.js";
import { BlockedOutletStore } from "./BlockedOutletStore.js";
import { FediLogin } from "../ui/FediLogin.js";
import { SetupView } from "../ui/SetupView.js";
import { SetupStore } from "../startpage/SetupStore.js";
import { InterestsDialog } from "../ui/InterestsDialog.js";
import { interestRows } from "../topics/interestRows.js";
import { TopicCatalog } from "../topics/TopicCatalog.js";
import { LogoutDialog } from "../ui/LogoutDialog.js";
import { ProfileTransferSection } from "../ui/ProfileTransferSection.js";
import { forgetRetired, ProfileTransfer, type ImportPlan } from "./ProfileTransfer.js";
import { isExtension } from "../platform/ext/webext.js";
import { errorText } from "../ui/statusText.js";
import { steppedBack } from "../ui/overlays.js";
import { firstThatApplies } from "../platform/back/BackKey.js";
import type { EmptyState } from "../ui/FrontPage.js";
import type { NewTabHead } from "../ui/NewTabHead.js";
import { FrontPageController } from "./FrontPageController.js";
import { SettingsController } from "./SettingsController.js";
import { SettingsStore } from "./SettingsStore.js";
import { NewsPool } from "./NewsPool.js";
import type { NewsItem } from "../domain/models.js";
import { DismissedStore } from "./DismissedStore.js";
import { FeedRefresher } from "./FeedRefresher.js";
import { StatsUpdater } from "./StatsUpdater.js";
import { WallCacheStore } from "./WallCacheStore.js";
import { RefreshScheduler, type SchedulerEvent } from "./RefreshScheduler.js";
import { fillPool, runRefreshCycle, type RefreshCycleDeps } from "./RefreshCycle.js";
import { REFRESH_LOCK, WALL_CHANNEL, type WallMessage } from "./RefreshProtocol.js";
import type { TabChannel } from "../platform/sync/TabChannel.js";
import { withDeadline, throwIfAborted } from "../platform/sync/Deadline.js";
import { AppError, toAppError, retryAtOf } from "../platform/net/NetErrors.js";
import { getConfig } from "../config/Config.js";
import { getStrings, getLocale, format } from "../lang/Strings.js";
import { AUTO_LOCALE, browserLanguages, resolveLocale, type LocaleChoice } from "../lang/locale.js";
import type { LanguagePickerState } from "../ui/languagePicker.js";
import { LocaleStore } from "./LocaleStore.js";
import { DiscoverController } from "./DiscoverController.js";
import { DiscoverFlags } from "./DiscoverFlags.js";
import { SourceSeeder } from "./SourceSeeder.js";
import { createStartPageServices, type StartPageServices } from "../startpage/services.js";
import { HashtagFeature } from "./HashtagFeature.js";
import { attempt } from "../util/attempt.js";
import { createLogger } from "../util/log.js";
import { MAX_TIMER_MS } from "../util/timer.js";
import { debug, isDebugEnabled } from "../util/debug.js";

const log = createLogger("app");

/** What a signed-in run works with. */
interface Session {
  pool: NewsPool;
  front: FrontPageController;
  settings: SettingsController;
  refresher: FeedRefresher;
  statsUpdater: StatsUpdater;
  services: StartPageServices;
  hashtags: HashtagFeature;
  interests: InterestsDialog;
  setup: SetupView;
  discover: DiscoverController;
}

/**
 * Application entry point. Owns the lifecycle (the platform is bootstrapped and
 * the locale loaded by `main.ts` before it is constructed): handle the OAuth
 * flow, and route to login or the front page — then keep the news pool filled
 * (scheduled + manual refresh, other tabs' results, settings that apply at
 * once). What becomes of the pool on the page is `FrontPageController`'s part.
 */
export class App {
  private readonly auth: OAuthClient;
  /** Target-specific OAuth redirect strategy (redirect vs launchWebAuthFlow). */
  private readonly authFlow: AuthFlow;
  private readonly settings: SettingsStore;
  /** Shared between the pipeline (writes the tree) and the Interests panel. */
  private readonly topicStore: TopicStore;
  /** Turns opened and dismissed stories into per-topic interest nudges. */
  private readonly learner: InterestLearner;
  /** Blocked outlet domains (PROFILE); also filters the pipeline. */
  private readonly blockedOutlets: BlockedOutletStore;
  private readonly wallCache: WallCacheStore;
  private readonly scheduler: RefreshScheduler;
  /** Cross-tab messages (see RefreshProtocol). */
  private readonly wallChannel: TabChannel<WallMessage>;
  /** The last-refresh timestamp this tab's pool reflects (own refresh, a
   *  received broadcast, or a cache merge) — another than the persisted one means
   *  a result was missed and the saved pool should be merged. */
  private syncedAt = 0;
  /** Set once somebody is signed in. */
  private session: Session | null = null;
  private instance = "";
  /** The saved pool has been read (it may have been empty). */
  private poolLoad: Promise<void> | null = null;
  /** There is a pool — saved, or loaded for the first time — and the scheduler owns refreshes. */
  private poolReady = false;
  private olderExhausted = false;
  /** The setup checklist came up by itself, before the news were seen. */
  private setupFirst = false;
  /** What the refresh running now has found so far, and who waits for the rest of it. */
  private arrived: NewsItem[] = [];
  private onFetched: (() => void) | null = null;
  /** Why the last refresh failed. */
  private refreshError: AppError | null = null;
  /** Why the first load failed, for the empty page. It is tried again by itself (`retryLater`). */
  private loadError: AppError | null = null;
  private loadRetry: Promise<void> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  /** That time came while the tab was hidden. */
  private retryOnShow = false;

  /** The user's language choice (PROFILE); changing it reloads the page. */
  private readonly localeStore: LocaleStore;

  constructor(
    private readonly root: HTMLElement,
    private readonly platform: Platform,
    /** The stored language choice this page was booted with. */
    private readonly localeChoice: LocaleChoice = AUTO_LOCALE,
    /** Date and weather above the search, where the page is a new tab. */
    private readonly head: NewTabHead | null = null,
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
    this.platform.backKey?.onPress(() => this.goBack());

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
          await this.offerSetup();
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
      // pool after the wipe; the next account must not start with it.
      await this.platform.storage.wipeCache();
      const login = this.showLogin();
      if (loginError) {
        login.setStatus("error", errorText(loginError.error.kind, { instance: loginError.instance }).text);
      }
      return;
    }

    await this.runDashboard(session.instance);
  }

  /**
   * The phone's Back key: closes the topmost of what is open — player, reading view, dialog,
   * setup, menu —, then goes back a view. False if nothing of that is left to do: then the app
   * is left. (Each of them has a history entry of its own as well, for the Back of a browser.)
   */
  private goBack(): boolean {
    const { session } = this;
    if (!session) return false; // the sign-in
    return firstThatApplies([
      () => session.front.closeTopmost(),
      () => session.setup.isShown && (void this.closeSetup(true), true),
      () => session.front.page.stepBack(),
    ]);
  }

  /** Dev only: expose core services + live samples on window.__fedi. */
  private installDebug(): void {
    if (!isDebugEnabled()) return;
    debug.installWindowHook({
      storage: this.platform.storage,
      auth: this.auth,
      settings: this.settings,
      topicStore: this.topicStore,
      items: () => this.session?.pool.currentItems,
      page: () => this.session?.front.page.shown ?? null,
    });
  }

  /** The document's language and title. Everything visible is built by the views. */
  private applyShellStrings(): void {
    document.documentElement.lang = getLocale();
    document.title = getStrings().app.documentTitle;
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
   * to close would be lost with the reload, so the old pool is dropped first and
   * the reloaded page builds it fresh.
   */
  private async changeLanguage(choice: LocaleChoice): Promise<void> {
    if (choice === this.localeChoice) return;
    await this.session?.settings.settled();
    if (this.session?.settings.takeRebuild()) {
      await this.platform.locks.run(REFRESH_LOCK, async () => {
        await this.wallCache.clear();
        await this.session?.front.editions.clear();
      });
    }
    await this.localeStore.save(choice);
    location.reload();
  }

  /** Signed in for the first time on this device: the setup checklist comes first. */
  private async offerSetup(): Promise<void> {
    await attempt("offer the setup", new SetupStore(this.platform.storage).offer());
  }

  private showLogin(): FediLogin {
    log.info("no session; showing login");
    this.head?.setWeather(null); // its view comes with the news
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
        await this.offerSetup();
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
    const blocked = await this.blockedOutlets.getBlocked();
    const dismissed = await new DismissedStore(this.platform.storage).load();

    // Nothing here waits on the network: in the extension this page is the
    // browser's new-tab page, opened constantly, so the stored edition must paint
    // straight from storage, and the only requests are the ones the refresh
    // protocol decides on. A rejected token surfaces on the first refresh; the
    // user's lists, which only the feed-source picker needs, are fetched there.
    const api = new MastodonApi(this.platform.net, instance);
    const services = createStartPageServices({
      ...this.platform,
      onRegionPlaces: async () => {
        await front.editions.outdate();
        front.regionChanged();
        this.wallChannel.post({ type: "region" });
      },
    });
    const hashtags = new HashtagFeature({
      platform: this.platform,
      api,
      feedSource: () => this.settings.feedSource,
      canFollow: () => this.auth.canFollow(),
      allowFollowing: () => void this.signInAgain(),
      announce: () => this.wallChannel.post({ type: "hashtags" }),
    });
    const pool: NewsPool = new NewsPool([], (domain) => blocked.has(domain) || front.steering.blocked.has(domain), dismissed, () => front.page.storyUrls());
    const front: FrontPageController = new FrontPageController(this.root, {
      platform: this.platform,
      head: this.head,
      pool,
      loadPool: () => this.syncFromCache(this.loadPool()),
      channel: this.wallChannel,
      services,
      learner: this.learner,
      hashtags,
      blockedOutlets: this.blockedOutlets,
      instance,
      lastRefreshAt: () => this.wallCache.loadLastFetch(),
      hasPool: () => this.hasSavedPool(),
      refresh: (onFetched) => this.fetchNews(onFetched),
      rescore: (items) => this.session!.statsUpdater.rescore(items),
      takeArrived: () => this.takeArrived(),
      isPoolFull: async () => !(await this.session!.refresher.needsBackfill()),
      emptyState: () => this.emptyState(),
      onSignIn: () => void this.signInAgain(),
      onOpenSources: () => this.session?.discover.open(),
      onOpenInterests: () => void this.session?.interests.open(),
      onOpenSettings: () => this.session?.settings.open(),
      onChangeTown: () => this.session?.settings.open("town"),
    });
    blocked.clear(); // from here on the list the user can change counts
    const interests = new InterestsDialog(this.root, {
      load: async () => interestRows(await new TopicCatalog(this.platform.storage, this.topicStore).list()),
      onChoose: (id, level) => this.setInterest(id, getConfig().ui.interests.levels[level]!, true),
      onReset: (id) => this.setInterest(id, getConfig().ui.interests.neutral, false),
    });
    const logout = new LogoutDialog(this.root, { instance, onConfirm: (keep) => void this.handleLogout(keep) });
    const settings = new SettingsController(this.root, {
      platform: this.platform,
      settings: this.settings,
      services,
      hashtags,
      blockedOutlets: this.blockedOutlets,
      steering: front.steering,
      languages: front.languages,
      sources: front.sources,
      instance,
      items: () => pool.currentItems,
      loadLists: () => api.lists(),
      loadAccount: async () => {
        const { acct, followingCount } = await api.verifyCredentials();
        return { acct, following: followingCount };
      },
      language: this.languageState(),
      ...this.transferSection(),
      onChangeLanguage: (choice) => void this.changeLanguage(choice),
      onInterval: () => void this.startScheduler(),
      onRebuild: () => void this.rebuildPool(),
      onOutdated: () => front.editions.outdate(),
      onRenew: () => void attempt("make a new edition", front.renew()),
      onRegion: () => front.regionChanged(),
      onStartPage: (what) => {
        if (what === "simple") void front.redraw();
        else if (what === "explain") void front.explainChanged();
        else if (what === "weather") void front.renderWeather();
        this.wallChannel.post({ type: "startPage" }); // the start block of a new tab hears it, too, in this tab as well (NewTabStart)
      },
      onOpenRanking: () => front.openRanking(),
      onBackgroundOff: () => this.wallChannel.post({ type: "stopBackground" }),
      onOpenSources: () => this.session?.discover.open(),
      onOpenInterests: () => void interests.open(),
      onOpenSetup: () => void this.openSetup(),
      onLogout: () => logout.open(),
    });
    this.session = {
      pool,
      front,
      settings,
      services,
      hashtags,
      interests,
      setup: new SetupView({
        actions: settings.actions,
        progress: () => services.setup.progress(),
        mark: async (step, state) => void (await attempt("note a setup step", services.setup.mark(step, state))),
        onClose: (later) => void this.closeSetup(later),
      }),
      refresher: new FeedRefresher(this.platform, this.settings, this.topicStore, instance),
      statsUpdater: new StatsUpdater(this.platform, this.topicStore, instance),
      discover: this.createDiscover(api, services),
    };
    void attempt("note a setup step", services.setup.mark("signedIn"));
    void attempt("forget settings nothing reads any more", forgetRetired(this.platform.storage));
    this.installOnlineState();
    this.wallChannel.subscribe((msg) => this.onWallMessage(msg));
    // A tab that was frozen or discarded may have missed messages: catch up from
    // the saved pool whenever it becomes visible again.
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) return;
      void this.syncFromCache();
      void front.renderWeather();
      if (this.retryOnShow) void this.retryColdLoad();
    });

    if ((await services.setup.isRunning()) && !(await services.prefs.simpleMode())) {
      this.setupFirst = true;
      await this.openSetup();
    }

    // The edition first: painted from storage, or — when it is time for a new
    // one — prepared, which may fetch (`fetchNews`). Then the pool, and the
    // scheduler, which refreshes only when the interval has passed since the last
    // successful refresh by *any* tab: opening more tabs never costs more.
    await front.start();
    await this.loadPool();
    if (!this.poolReady && !(await this.hasSavedPool())) {
      // Nothing saved, and nothing fetched on the way: the first load, now — unless
      // that has just failed. Then it is tried again later, and takes over from here.
      if (!this.loadError) await this.fetchNews();
      if (!this.poolReady) {
        if (!front.page.shown) await front.composeAnew(); // says why there is nothing
        return;
      }
      front.poolChanged();
    }
    this.poolReady = true;
    void this.session.setup.outletsChanged();
    await this.startScheduler();
    front.poolChanged();
    void this.maybeOpenDiscover();
  }

  /** `chosen`: by the user, so learning leaves it alone from now on. */
  private setInterest(id: string, value: number, chosen: boolean): void {
    void attempt("store an interest", this.topicStore.setInterest(id, value));
    void attempt("store an interest", this.topicStore.setLocked(id, chosen));
  }

  /** Read the saved pool, once. */
  private loadPool(): Promise<void> {
    this.poolLoad ??= (async () => {
      // The time before the pool: writers save the pool first (RefreshProtocol),
      // so a refresh landing between the two reads leaves this tab behind — and
      // merging later — not falsely current.
      const at = await this.wallCache.loadLastFetch();
      this.session!.pool.appendItems(await this.wallCache.load());
      this.syncedAt = at ?? 0;
      this.poolReady ||= await this.hasSavedPool();
      if (this.poolReady) this.olderExhausted = await this.session!.refresher.olderExhausted();
    })();
    return this.poolLoad;
  }

  /**
   * Whether a pool was saved — one without stories counts if it was looked for a
   * moment ago: a feed without news must not cost a full fetch in every new tab.
   */
  private async hasSavedPool(): Promise<boolean> {
    if (!(await this.wallCache.isSaved())) return false; // e.g. an update discarded it
    return (this.session?.pool.currentItems.length ?? 0) > 0 || this.isRecent(await this.wallCache.loadLastFetch());
  }

  /** Whether a refresh at `at` is recent enough that opening the page needs no other. */
  private isRecent(at: number | null): boolean {
    // With periodic refresh off, the default interval still paces page openings.
    const interval = this.settings.progressiveKnobs.REFRESH_INTERVAL_MS || getConfig().progressive.REFRESH_INTERVAL_MS;
    const age = at === null ? Infinity : Date.now() - at;
    return age >= 0 && age < interval;
  }

  /**
   * Fetch news because the page asks for it (an edition is due, "Check for
   * news"): the first load if there is no pool yet, else a refresh through the
   * shared lock. Null, or why it failed. `onFetched`: the new stories are in the pool,
   * though the refresh still has other things to do.
   */
  private async fetchNews(onFetched: (() => void) | null = null): Promise<AppError | null> {
    const failed = (error: AppError | null): AppError => error ?? new AppError("no news fetched", "unknown");
    await this.loadPool();
    if (!this.poolReady) {
      if (!(await this.coldLoad())) return failed(this.loadError);
      void this.startScheduler(); // it may have been given up on when the first try failed
      return null;
    }
    this.onFetched = onFetched;
    // The task goes along: when a page opens, the loop hasn't been started yet. It must not
    // be stopped for this either — it may just have begun the very refresh asked for.
    const outcome = await this.scheduler.refreshNow((signal) => this.refreshFeed(signal));
    if (outcome === "skipped" || outcome === "busy") await this.syncFromCache();
    this.onFetched = null;
    return outcome === "failed" ? failed(this.refreshError) : null;
  }

  /** Put what the running refresh has found so far into the pool. */
  private takeArrived(): void {
    this.session?.pool.appendItems(this.arrived);
    this.arrived = [];
  }

  /** What an empty page says, and offers. */
  private emptyState(): EmptyState {
    const s = getStrings();
    const session = this.session!;
    if (this.loadError) {
      const view = errorText(this.loadError.kind, { instance: this.instance, retryAt: retryAtOf(this.loadError) });
      const again = (): void => {
        session.front.prepare();
        void this.retryColdLoad();
      };
      const retry = { label: s.errors.tryAgain, onClick: again };
      const signIn = { label: s.errors.signInAgain, onClick: () => void this.signInAgain() };
      return { title: s.app.loadFailed, text: view.text, actions: [view.action === "signIn" ? signIn : retry] };
    }
    // What a hidden website posts never reaches the pool: with one hidden, that is the likely reason.
    const hidden = session.pool.currentItems.length > 0 || session.front.steering.blocked.size > 0;
    const findSources = { label: s.empty.findSources, helper: true, onClick: () => session.discover.open() };
    if (session.pool.currentItems.length > 0 && session.pool.currentItems.every((i) => session.front.languages.hides(i))) {
      const showLanguages = { label: s.empty.showLanguages, helper: true, onClick: () => session.settings.open("languages") };
      return { title: s.empty.title, text: s.empty.otherLanguages, actions: [showLanguages] };
    }
    if (session.pool.currentItems.length > 0 && session.pool.currentItems.every((i) => session.front.languages.hides(i) || session.front.sources.hides(i))) {
      const showShared = { label: s.empty.showShared, helper: true, onClick: () => session.settings.open("shared") };
      return { title: s.empty.title, text: s.empty.noNewsSources, actions: [findSources, showShared] };
    }
    const showHidden = { label: s.empty.showHidden, helper: true, onClick: () => session.settings.open("hidden") };
    const lookBack = { label: s.empty.lookBack, helper: true, onClick: () => void this.lookBack() };
    return {
      title: s.empty.title,
      text: hidden ? s.empty.allHidden : s.empty.text,
      actions: [...(hidden ? [showHidden] : []), findSources, ...(this.olderExhausted ? [] : [lookBack])],
    };
  }

  private createDiscover(api: MastodonApi, services: StartPageServices): DiscoverController {
    return new DiscoverController({
      platform: this.platform,
      api,
      instance: this.instance,
      settings: this.settings,
      canFollow: () => this.auth.canFollow(),
      onAllowFollowing: () => this.allowFollowing(),
      onFollowed: async (ids) => {
        void attempt("note a setup step", services.setup.mark("sources"));
        const { setup } = this.session!;
        void setup.countSources();
        const left = await this.seedFromFollowed(api, ids);
        void setup.outletsChanged();
        return left;
      },
    });
  }

  /** The setup checklist in place of the news, which go on being fetched. */
  private async openSetup(): Promise<void> {
    const { setup, services } = this.session!;
    if (setup.isShown) return;
    await attempt("note that the setup is open", services.setup.setRunning(true));
    await setup.show();
    this.root.append(setup.element);
    this.root.classList.add("is-setup");
    window.scrollTo(0, 0);
  }

  /** Finished, or to be continued later: to the news. */
  private async closeSetup(later: boolean): Promise<void> {
    const { setup, services, settings, front } = this.session!;
    await settings.settled();
    await attempt("note that the setup is closed", services.setup.setRunning(false));
    const sourcesChanged = setup.hide();
    setup.element.remove();
    this.root.classList.remove("is-setup");
    front.page.reveal();
    window.scrollTo(0, 0);
    if (later) front.answer(getStrings().toast.setupLater);
    // An edition nobody has seen yet is made again with the sources chosen just now.
    if (sourcesChanged && this.setupFirst && front.page.shown) {
      await front.editions.clear();
      front.forget();
      await front.composeAnew();
    } else await attempt("make a new edition", front.renew()); // other languages were chosen
    this.setupFirst = false;
    void this.maybeOpenDiscover();
  }

  /**
   * Open Discover by itself when it helps: right after the "Allow following"
   * sign-in, or once per sign-in when there is no news at all — an account that
   * follows no outlets yet. A page with stories never opens it, so it adds no
   * requests there.
   */
  private async maybeOpenDiscover(): Promise<void> {
    const flags = new DiscoverFlags(this.platform.storage);
    if (await flags.takeResume()) return this.session?.discover.open();
    if (this.session?.setup.isShown) return; // finding sources is its first step
    if (!getConfig().ui.discover.firstRunAutoOpen || (this.session?.pool.currentItems.length ?? 0) > 0) return;
    if (await this.session?.services.prefs.simpleMode()) return; // it shows the news and nothing else by itself
    if (await flags.takeFirstRun()) this.session?.discover.open();
  }

  /**
   * "Allow following": sign in again on the same instance asking for the
   * configured scopes (the app is re-registered if its old registration was
   * read-only). The profile, settings and pool stay; Discover reopens after.
   */
  private async allowFollowing(): Promise<void> {
    const flags = new DiscoverFlags(this.platform.storage);
    await flags.setResume();
    // Refused or closed: Discover is still open here, a later tab needn't open it.
    if (!(await this.signInAgain())) await flags.takeResume();
  }

  /**
   * Fill the pool from newly followed accounts' recent posts (their older posts
   * never reach the home timeline). Under the refresh lock and the task
   * deadline, like a refresh; the new stories are saved and posted to the other
   * tabs as an `older` message (they only add to the pool). Returns the ids it
   * couldn't do yet.
   */
  private async seedFromFollowed(api: MastodonApi, ids: string[]): Promise<string[]> {
    let left = ids;
    if (!this.session || ids.length === 0) return left;
    const { pool, refresher, front } = this.session;
    try {
      await this.platform.locks.run(REFRESH_LOCK, () =>
        withDeadline(getConfig().refresh.scheduler.taskTimeoutMs, async (signal) => {
          // Another tab or the background may have refreshed while we waited:
          // saving our pool without its stories would lose them.
          await this.syncFromCache();
          const { items, left: rest } = await new SourceSeeder(api, refresher).seed(ids, pool.knownUrls());
          throwIfAborted(signal);
          left = rest;
          if (items.length === 0) return;
          pool.appendItems(items);
          await this.wallCache.save(pool.currentItems);
          this.wallChannel.post({ type: "older", items });
        }),
      );
      front.poolChanged();
    } catch (err) {
      log.warn("fetching the new sources' stories failed", err);
      front.setError(toAppError(err));
    }
    return left;
  }

  /** Try a failed first load again, once at a time; when it works, the scheduler takes over. */
  private retryColdLoad(): Promise<void> {
    this.loadRetry ??= (async () => {
      const { front } = this.session!;
      const loaded = await this.coldLoad();
      // An edition from before stays; an empty page gets its news, or the reason as it is now.
      if (!front.page.shown) await front.composeAnew();
      if (!loaded) return;
      front.poolChanged();
      await this.startScheduler();
      void this.maybeOpenDiscover();
    })().finally(() => (this.loadRetry = null));
    return this.loadRetry;
  }

  /** The first load failed: again in a while, or as soon as the connection is back — unless only signing in helps. */
  private retryLater(error: AppError): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (error.kind === "auth" || error.kind === "signIn") return;
    const wait = Math.max(getConfig().refresh.scheduler.retryMs, (retryAtOf(error) ?? 0) - Date.now());
    this.retryTimer = setTimeout(() => {
      if (document.hidden) this.retryOnShow = true; // hidden tabs don't fetch
      else void this.retryColdLoad();
    }, Math.min(wait, MAX_TIMER_MS));
  }

  /**
   * First load with nothing saved: the most recent stories, then — still before
   * the first edition, but not for long — the rest of the time span
   * (`completePool`). Held under the refresh lock (waiting if needed); if another
   * tab filled the cache while we waited, take that instead of fetching again. Not
   * deadline-bound: every request in it has its own timeout, so it always
   * finishes. Returns false if it failed.
   */
  private async coldLoad(): Promise<boolean> {
    const { pool, refresher, services, front } = this.session!;
    this.loadError = null;
    this.retryOnShow = false;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    let startPage: Promise<void> | null = null;
    try {
      // Waiting (not `ifAvailable`) acquisition always ends up holding the lock.
      await this.platform.locks.run(REFRESH_LOCK, async () => {
        if (await this.hasSavedPool()) return this.syncFromCache(); // another tab loaded it while we waited
        // Beside the news and shown as soon as it is there: after an update there may be no weather either.
        startPage = services.refresh().then(() => front.renderWeather());
        void services.refreshRegion();
        for await (const event of refresher.stream({ delta: false })) {
          if (event.type === "settled" && event.item) pool.appendItems([event.item]);
        }
        await this.wallCache.save(pool.currentItems);
        await refresher.commitCursor();
        this.syncedAt = Date.now();
        await this.wallCache.saveLastFetch(this.syncedAt);
        // Nobody followed posts news often: search the whole span before saying so.
        if (pool.currentItems.length === 0) await fillPool(this.cycleDeps(), pool);
      });
    } catch (err) {
      log.error("first load failed", err);
      const error = toAppError(err);
      if (this.isListGone(error)) {
        await this.settings.resetFeedSource();
        return this.coldLoad();
      }
      this.loadError = error;
      front.setError(navigator.onLine === false ? null : error);
      this.retryLater(error);
      return false;
    }
    this.poolReady = true;
    front.setError(null);
    this.olderExhausted = await refresher.olderExhausted();
    if (!startPage) void front.renderWeather(); // the other tab has fetched it
    // The first few hours make a thin edition: give the rest of the span a moment.
    const { composeWaitMs } = getConfig().ui.edition;
    await Promise.race([this.completePool(), new Promise((r) => setTimeout(r, composeWaitMs))]);
    return true;
  }

  /** What a refresh cycle works with in this tab. */
  private cycleDeps(): RefreshCycleDeps {
    const { refresher, statsUpdater, services, hashtags } = this.session!;
    return { refresher, statsUpdater, wallCache: this.wallCache, channel: this.wallChannel, startPage: services, hashtags: hashtags.controller };
  }

  /**
   * After a first load: page back over the rest of the time span (`fillPool`).
   * Under the refresh lock and the task deadline, like a refresh. Quiet: if it
   * fails or the tab is closed the next refresh continues.
   */
  private async completePool(): Promise<void> {
    const { pool, front, setup } = this.session!;
    try {
      await this.platform.locks.run(REFRESH_LOCK, () =>
        withDeadline(getConfig().refresh.scheduler.taskTimeoutMs, async (signal) => {
          await this.syncFromCache();
          await fillPool(this.cycleDeps(), pool, { signal });
        }),
      );
      front.poolFilled(setup.isShown);
    } catch (err) {
      log.warn("completing the time span failed", err);
    }
  }

  /** "Look further back" on an empty page: older stories than the time span covers. */
  private async lookBack(): Promise<void> {
    const { pool, refresher, front } = this.session!;
    try {
      await this.platform.locks.run(REFRESH_LOCK, () =>
        withDeadline(getConfig().refresh.scheduler.taskTimeoutMs, async (signal) => {
          await this.syncFromCache();
          const older = await refresher.loadOlder(pool.currentItems);
          throwIfAborted(signal);
          pool.appendItems(older.newItems);
          await this.wallCache.save(pool.currentItems);
          throwIfAborted(signal);
          await refresher.commitOlderCursor();
          this.olderExhausted = older.exhausted;
          if (older.newItems.length > 0) this.wallChannel.post({ type: "older", items: older.newItems });
        }),
      );
    } catch (err) {
      log.warn("looking further back failed", err);
      front.setError(toAppError(err));
    }
    await front.composeAnew();
  }

  /**
   * The Mastodon list the feed shows was deleted (its timeline is a 404). Nothing
   * the user could retry: the feed goes back to everyone they follow.
   */
  private isListGone(error: AppError): boolean {
    return error.kind === "notFound" && this.settings.feedSource.kind === "list";
  }

  /**
   * One background refresh (run by the scheduler under the cross-tab lock,
   * bounded by `refresh.scheduler.taskTimeoutMs`): `runRefreshCycle` — the
   * same cycle the extension background runs — on this tab's pool. Throws on
   * failure so the scheduler backs off; the edition stays up.
   */
  private async refreshFeed(signal?: AbortSignal): Promise<void> {
    if (!this.session) return;
    const { pool, refresher } = this.session;
    // If another context refreshed and we missed its broadcast, adopt that
    // first so our known-URL set (and thus the delta handling) is current.
    await this.syncFromCache();
    this.arrived = [];
    const { at, newItems, requests } = await runRefreshCycle(this.cycleDeps(), pool, {
      ...(signal ? { signal } : {}),
      onItem: (item) => this.arrived.push(item),
      onFetched: () => {
        this.takeArrived();
        this.onFetched?.();
      },
    });
    this.syncedAt = at;
    this.olderExhausted = await refresher.olderExhausted();
    log.info("refresh complete", { requests, new: newItems.length });
  }

  /** What a run of the scheduler means for the page: the pool changed, or something is wrong. */
  private onSchedulerEvent(event: SchedulerEvent): void {
    const front = this.session?.front;
    if (!front || event.type === "started") return;
    void front.renderWeather(); // the weather comes with the refresh, even a failed one
    if (event.outcome === "failed") {
      const error = (this.refreshError = toAppError(event.error));
      if (this.isListGone(error)) {
        void this.settings.resetFeedSource().then(() => this.rebuildPool());
        return;
      }
      // Offline explains itself; don't stack an error on it.
      front.setError(navigator.onLine === false ? null : error);
      return;
    }
    if (event.outcome === "ran") {
      front.setError(null);
      front.poolChanged();
    } else void this.syncFromCache();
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
      this.session?.front.setError(toAppError(err));
      return false;
    }
  }

  /** Cross-tab messages (see RefreshProtocol). */
  private onWallMessage(msg: WallMessage): void {
    if (!this.session) return;
    const { pool, front } = this.session;
    front.onMessage(msg);
    switch (msg.type) {
      case "refreshed":
        // Another tab finished a refresh: merge its delta (no network).
        if (msg.at === this.syncedAt || !this.poolReady) return; // already merged from the cache, or still to be read
        pool.applyUpdates(msg.updated);
        pool.appendItems(msg.newItems);
        if (msg.newItems.length > 0) pool.pruneExpired();
        this.syncedAt = msg.at;
        front.setError(null);
        front.poolChanged();
        void front.renderWeather();
        log.info("merged another context's refresh", { new: msg.newItems.length });
        return;
      case "older":
        pool.appendItems(msg.items);
        front.poolChanged();
        return;
      case "hashtags":
        void this.session.hashtags.sync();
        return;
      case "reset":
        void this.adoptRebuild();
        return;
      case "loggedOut":
      case "profileReplaced":
        front.stop();
        location.reload();
        return;
    }
  }

  /** If the saved pool reflects another refresh than this tab's, merge it in. */
  private async syncFromCache(loaded = this.poolLoad): Promise<void> {
    if (!this.session || !loaded) return;
    await loaded;
    const at = await this.wallCache.loadLastFetch();
    // Different, not later: a corrected clock can take the time backwards.
    if (at == null || at === this.syncedAt) return;
    this.session.pool.mergeFrom(await this.wallCache.load());
    this.syncedAt = at;
    this.olderExhausted = await this.session.refresher.olderExhausted();
    this.session.front.setError(null);
    this.session.front.poolChanged();
    log.info("merged a newer pool from the cache");
  }

  /**
   * (Re)start the periodic refresh from the current saved interval. The
   * scheduler checks right away and refreshes only if the interval has elapsed
   * since the last successful refresh by any tab. With refresh disabled
   * (interval 0) the news are still refreshed on open, unless that just happened.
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

  /** Online/offline: say so, and catch up as soon as the connection is back. */
  private installOnlineState(): void {
    const update = (): void => {
      void this.session?.front.showTrouble();
      if (navigator.onLine === false) return;
      if (this.loadError) return void this.retryColdLoad();
      if (!this.poolReady) return;
      this.scheduler.resetBackoff();
      void this.scheduler.check();
    };
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    if (navigator.onLine === false) update();
  }

  /**
   * Rebuild the pool from scratch for the current feed source / time span —
   * what a change of either needs (the old items, both cursors and every edition
   * belong to the old feed). Under the refresh lock: clear the cache and tell the
   * other tabs (they follow once the lock frees), then load as the first time.
   */
  private async rebuildPool(): Promise<void> {
    if (!this.session) return;
    const { pool, front } = this.session;
    log.info("settings changed; rebuilding the pool");
    this.scheduler.stop();
    this.poolReady = false;
    await this.platform.locks.run(REFRESH_LOCK, async () => {
      await this.wallCache.clear();
      await front.editions.clear();
      front.forget();
      pool.reset();
      this.wallChannel.post({ type: "reset" });
    });
    // `clear` leaves an empty pool behind, which must not pass for "nothing new".
    this.syncedAt = 0;
    const loaded = await this.coldLoad();
    await front.composeAnew();
    if (loaded) await this.startScheduler();
  }

  /** Another tab rebuilds the pool: reload the settings and follow. */
  private async adoptRebuild(): Promise<void> {
    if (!this.session) return;
    const { pool, front } = this.session;
    log.info("another tab is rebuilding the pool; following");
    this.scheduler.stop();
    await this.settings.load();
    pool.reset();
    front.forget();
    await this.platform.locks.run(REFRESH_LOCK, async () => {
      pool.appendItems(await this.wallCache.load());
      this.syncedAt = (await this.wallCache.loadLastFetch()) ?? 0;
    });
    await front.composeAnew();
    await this.startScheduler();
  }

  /** The Settings block for saving / loading the profile. */
  private transferSection(): { transferSection: HTMLElement } {
    const transfer = new ProfileTransfer(this.platform.storage);
    const section = new ProfileTransferSection(this.root, {
      files: this.platform.files,
      exportFile: () => transfer.exportFile(),
      parse: (text) => transfer.parse(text),
      apply: (plan) => this.importProfile(transfer, plan),
    });
    return { transferSection: section.element };
  }

  /**
   * Replace the profile with a loaded file's (already validated and
   * confirmed). Under the refresh lock, so no refresh writes the topic tree
   * meanwhile; the saved pool is dropped too (it was ranked with the old
   * interests and time span), then every tab reloads with the new profile —
   * told while the lock is still held, so none starts a refresh with settings it
   * read before. If storing fails nothing changed and the scheduler resumes.
   */
  private async importProfile(transfer: ProfileTransfer, plan: ImportPlan): Promise<void> {
    await this.session?.settings.settled();
    this.scheduler.stop();
    try {
      await this.platform.locks.run(REFRESH_LOCK, async () => {
        await transfer.apply(plan);
        // The profile is in: from here on the import has succeeded, and a cache
        // that can't be cleared only means some old stories until they expire.
        await this.wallCache.clear().catch((err) => log.warn("pool not cleared", err));
        await this.session?.front.editions.clear().catch((err) => log.warn("editions not cleared", err));
        this.wallChannel.post({ type: "profileReplaced" });
      });
    } catch (err) {
      if (this.poolReady) void this.startScheduler();
      throw err;
    }
    this.session?.settings.takeRebuild(); // the reload starts afresh anyway
    this.session?.front.stop();
    setTimeout(() => location.reload(), getConfig().profileTransfer.reloadDelayMs);
  }

  /**
   * Log out: revoke + wipe the session (token, cache). `keepProfile` keeps the
   * learned interests, blocked outlets and settings on this device (the feed
   * source resets to Home — a list belongs to the account); otherwise the
   * profile is wiped too, and with it goes the record of the hashtags the app follows:
   * they are unfollowed first. Every other tab reloads to the login screen.
   */
  private async handleLogout(keepProfile: boolean): Promise<void> {
    log.info("logging out", { keepProfile });
    this.scheduler.stop();
    this.session?.front.stop();
    this.wallChannel.post({ type: "stopBackground" });
    // While the token still works.
    if (this.session) await attempt("settle the followed hashtags", this.session.hashtags.controller.signingOut(keepProfile));
    await this.auth.logout();
    if (keepProfile) {
      // Refused when another tab has just replaced the profile; the others must hear of the logout all the same.
      await attempt("reset the news source", this.settings.resetFeedSource());
      if (this.session) await attempt("reset the setup", this.session.services.setup.resetAccountSteps());
    } else {
      await this.platform.storage.wipeProfile();
    }
    this.wallChannel.post({ type: "loggedOut" });
    await steppedBack(); // the question has just closed
    location.reload(); // re-boot; `start` finds no session and shows login
  }
}
