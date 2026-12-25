import { bootstrapPlatform, type Platform } from "./Bootstrap.js";
import type { AuthFlow } from "../auth/AuthFlow.js";
import { OAuthClient } from "../auth/OAuthClient.js";
import { MastodonApi } from "../mastodon/MastodonApi.js";
import { TopicStore } from "../topics/TopicStore.js";
import { CooccurrenceStore } from "../topics/CooccurrenceStore.js";
import { InterestLearner } from "../topics/InterestLearner.js";
import { BlockedOutletStore } from "./BlockedOutletStore.js";
import { FediLogin } from "../ui/FediLogin.js";
import { Dashboard } from "../ui/Dashboard.js";
import { SettingsDialog } from "../ui/SettingsDialog.js";
import { InterestsDialog } from "../ui/InterestsDialog.js";
import { ReorderBanner } from "../ui/ReorderBanner.js";
import { SettingsStore } from "./SettingsStore.js";
import { FeedRefresher } from "./FeedRefresher.js";
import { StatsUpdater } from "./StatsUpdater.js";
import { WallCacheStore } from "./WallCacheStore.js";
import { RefreshScheduler } from "./RefreshScheduler.js";
import { RequestBudget } from "./RequestBudget.js";
import { REFRESH_LOCK, WALL_CHANNEL, type WallMessage } from "./RefreshProtocol.js";
import type { TabChannel } from "../platform/sync/TabChannel.js";
import { getConfig } from "../config/Config.js";
import { getStrings, format } from "../lang/Strings.js";
import type { MastodonList } from "../mastodon/MastodonApi.js";
import { escapeHtml } from "../util/url.js";
import { createLogger } from "../util/log.js";
import { debug, isDebugEnabled } from "../util/debug.js";

const HOUR_MS = 60 * 60 * 1000;

const log = createLogger("app");

/**
 * Application entry point. Owns the lifecycle: bootstrap the platform, handle
 * the OAuth flow, and route to login or the (eventually) tile wall.
 */
export class App {
  private readonly platform: Platform;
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

  constructor(private readonly root: HTMLElement) {
    this.platform = bootstrapPlatform();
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
    });
    this.wallChannel = this.platform.channel<WallMessage>(WALL_CHANNEL);
  }

  async start(): Promise<void> {
    log.info("app starting");
    this.applyShellStrings();
    this.installDebug();

    // OAuth redirect return (dev page / standalone): exchange the `?code` for a
    // token, then clean the URL. The extension flow returns the code inline in
    // `beginLogin` instead, so `codeFromReturn` is null there.
    const returnedCode = await this.authFlow.codeFromReturn();
    if (returnedCode) {
      log.info("OAuth redirect detected; completing login");
      try {
        await this.auth.completeLogin(returnedCode, this.authFlow.redirectUri());
      } catch (err) {
        log.error("completeLogin failed", err);
      }
      this.authFlow.clearReturn();
    }

    const session = await this.auth.currentSession();
    if (!session) {
      this.showLogin();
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

  /** Fill the static shell (document title, header, buttons) from the locale. */
  private applyShellStrings(): void {
    const s = getStrings().app;
    document.title = s.documentTitle;
    const set = (selector: string, text: string): void => {
      const el = this.root.querySelector<HTMLElement>(selector);
      if (el) el.textContent = text;
    };
    set(".app__title", s.headerTitle);
    set("#discover-btn", s.discover);
    set("#interests-btn", s.interests);
    set("#settings-btn", s.settings);
  }

  private showLogin(): void {
    log.info("no session; showing login");
    const login = new FediLogin(this.root, (instance) => {
      void this.beginLogin(instance, login);
    });
    login.render();
  }

  private async beginLogin(instance: string, login: FediLogin): Promise<void> {
    try {
      login.setStatus("pending", format(getStrings().login.connecting, { instance }));
      const url = await this.auth.beginLogin(instance, this.authFlow.redirectUri());
      // Dev page: navigates to the authorize page and never resolves (the code
      // arrives on reload via `start`). Extension: resolves with the auth code.
      const code = await this.authFlow.authorize(url);
      if (code) {
        await this.auth.completeLogin(code, this.authFlow.redirectUri());
        location.reload(); // re-boot with a fresh shell; `start` finds the session
      }
    } catch (err) {
      log.error("beginLogin failed", err);
      login.setStatus("error", err instanceof Error ? err.message : String(err));
    }
  }

  private async runDashboard(instance: string): Promise<void> {
    await this.settings.load();
    this.blockedDomains = await this.blockedOutlets.getBlocked();

    // Friendly proof-of-token log line; non-blocking for the wall.
    const api = new MastodonApi(this.platform.net, instance);
    try {
      const account = await api.verifyCredentials();
      log.info("logged in", {
        acct: account.acct,
        followers: account.followersCount,
      });
    } catch (err) {
      log.warn("verify_credentials failed (continuing to load timeline)", err);
    }

    // The user's lists populate the feed-source picker; best-effort.
    let lists: MastodonList[] = [];
    try {
      lists = await api.lists();
    } catch (err) {
      log.warn("lists fetch failed (list-mode picker will show home only)", err);
    }
    this.installSettings(lists);
    this.installInterests();

    this.refresher = new FeedRefresher(this.platform, this.settings, this.topicStore, instance);
    this.statsUpdater = new StatsUpdater(this.platform, this.topicStore, instance);

    const prog = this.settings.progressiveKnobs;
    const banner = new ReorderBanner(this.root, {
      onReorder: () => this.dashboard?.reorderAll(),
      onDismiss: () => {},
    });
    const dashboard = new Dashboard(this.root, {
      fraction: prog.FIRST_PAINT_FRACTION,
      reconcileMs: prog.RECONCILE_INTERVAL_MS,
      timeoutMs: getConfig().progressive.FIRST_PAINT_TIMEOUT_MS,
      onDivergent: () => banner.show(),
      onItemsChanged: (items) => void this.wallCache.save(items),
      onOpen: (item) => void this.learner.reinforce(item.topics),
      onOpenExternal: (url) => this.platform.opener.open(url),
      onNotInterested: (item) => void this.learner.devalue(item.topics),
      onNotInterestedTopic: (_item, topic) => void this.learner.devalueOne(topic),
      onResetTopic: (topic) =>
        void this.topicStore.setInterest(topic, getConfig().ui.interests.neutral),
      onBlockOutlet: (item) => {
        this.blockedDomains.add(item.outletDomain);
        void this.blockedOutlets.block(item.outletDomain);
      },
      isBlocked: (domain) => this.blockedDomains.has(domain),
    });
    this.dashboard = dashboard;

    // Other tabs' refresh results: merge them instead of re-fetching.
    this.wallChannel.subscribe((msg) => this.onWallMessage(msg));
    // A tab that was frozen/discarded may have missed broadcasts: catch up from
    // the shared wall cache whenever it becomes visible again.
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) void this.syncFromCache();
    });

    // Warm start: paint cached tiles (even day-old ones) instantly — no loading
    // screen. Whether we ALSO fetch now is the scheduler's call: only when the
    // refresh interval has elapsed since the last successful refresh by *any*
    // tab, so reloading or opening more tabs never re-hits the API more often
    // than the interval. Cold start (no cache) always fetches, under the
    // refresh lock so two tabs opened together don't both do it. Stale tiles
    // are pruned only once a refresh brings fresher content.
    try {
      const cached = await this.wallCache.load();
      if (cached.length > 0) {
        log.info("warm start from cache", { tiles: cached.length });
        dashboard.seed(cached);
        this.syncedAt = (await this.wallCache.loadLastFetch()) ?? 0;
      } else {
        await this.coldLoad(dashboard);
      }
    } catch (err) {
      log.error("dashboard failed", err);
      this.renderError(err);
      return;
    }

    await this.startScheduler();
  }

  /**
   * First load with an empty cache: stream the full pipeline into the wall. Held
   * under the refresh lock (waiting if needed); if another tab filled the cache
   * while we waited, paint that instead of fetching again.
   */
  private async coldLoad(dashboard: Dashboard): Promise<void> {
    const refresher = this.refresher!;
    // Waiting (not `ifAvailable`) acquisition always ends up holding the lock.
    await this.platform.locks.run(REFRESH_LOCK, async () => {
      const cached = await this.wallCache.load();
      if (cached.length > 0) {
        log.info("cache filled by another tab while waiting; seeding from it");
        dashboard.seed(cached);
        this.syncedAt = (await this.wallCache.loadLastFetch()) ?? 0;
        return;
      }
      await dashboard.load(refresher.stream({ delta: false }));
      await this.wallCache.save(dashboard.currentItems);
      await refresher.commitCursor();
      const at = Date.now();
      await this.wallCache.saveLastFetch(at);
      this.syncedAt = at;
    });
  }

  /**
   * One background refresh (run by the scheduler under the cross-tab lock) —
   * two steps sharing one request budget: (1) the pipeline fetches the timeline
   * delta (plus due pending-card re-checks), (2) the stats updater re-scores
   * existing tiles, re-fetching the stalest sharers within what's left of the
   * budget. Then the result is persisted and broadcast to the other tabs.
   * Throws on failure so the scheduler backs off; the cached wall stays up.
   */
  private async refreshFeed(): Promise<void> {
    const dashboard = this.dashboard;
    if (!dashboard || !this.refresher || !this.statsUpdater) return;
    // If another tab refreshed and we missed its broadcast, adopt that first so
    // our known-URL set (and thus the delta handling) is current.
    await this.syncFromCache();
    const budget = new RequestBudget(getConfig().refresh.statsUpdater.requestBudget);
    // Fetch new items first (this folds them into the baseline), then re-score
    // existing tiles — passing the statuses the timeline already returned for
    // known URLs so the updater only re-fetches the gaps. Sequential so the
    // updater never reads the topic tree / baseline mid-write.
    const { newItems, knownStatuses } = await this.refresher.refresh(dashboard.knownUrls(), budget);
    const updated = await this.statsUpdater.update(dashboard.currentItems, knownStatuses, {
      budget,
      visibleUrls: dashboard.visibleUrls(),
    });
    dashboard.applyUpdates(updated);
    dashboard.appendItems(newItems);
    if (newItems.length > 0 || updated.length > 0) dashboard.pruneExpired();
    // Wall first, then cursor + timestamp (RefreshProtocol), then tell the others.
    await this.wallCache.save(dashboard.currentItems);
    await this.refresher.commitCursor();
    const at = Date.now();
    await this.wallCache.saveLastFetch(at);
    this.syncedAt = at;
    this.wallChannel.post({ type: "refreshed", at, newItems, updated });
    log.info("refresh complete", { requests: budget.spent, new: newItems.length });
  }

  /** Another tab finished a refresh: merge its delta (no network). */
  private onWallMessage(msg: WallMessage): void {
    const dashboard = this.dashboard;
    if (!dashboard || msg.type !== "refreshed" || msg.at <= this.syncedAt) return;
    dashboard.applyUpdates(msg.updated);
    dashboard.appendItems(msg.newItems);
    if (msg.newItems.length > 0 || msg.updated.length > 0) dashboard.pruneExpired();
    this.syncedAt = msg.at;
    log.info("merged another tab's refresh", { new: msg.newItems.length });
  }

  /** If the shared cache reflects a newer refresh than this wall, merge it in. */
  private async syncFromCache(): Promise<void> {
    const dashboard = this.dashboard;
    if (!dashboard) return;
    const at = await this.wallCache.loadLastFetch();
    if (at == null || at <= this.syncedAt) return;
    dashboard.mergeFrom(await this.wallCache.load());
    this.syncedAt = at;
    log.info("merged a newer wall from the cache");
  }

  /**
   * (Re)start the periodic refresh from the current saved interval. The
   * scheduler checks right away and refreshes only if the interval has elapsed
   * since the last successful refresh by any tab. With refresh disabled
   * (interval 0) the wall is still refreshed once on open, as before.
   */
  private async startScheduler(): Promise<void> {
    const interval = this.settings.progressiveKnobs.REFRESH_INTERVAL_MS;
    const task = (): Promise<void> => this.refreshFeed();
    if (interval <= 0) {
      this.scheduler.stop();
      await this.scheduler.runNow(task);
      return;
    }
    await this.scheduler.start(interval, task);
  }

  /** Wire the header Settings button to a dialog holding settings + logout. */
  private installSettings(lists: MastodonList[]): void {
    const prog = this.settings.progressiveKnobs;
    const dialog = new SettingsDialog(this.root, {
      minHours: this.settings.feedKnobs.MIN_TIME_WINDOW_MS / HOUR_MS,
      firstPaintPercent: Math.round(prog.FIRST_PAINT_FRACTION * 100),
      reconcileSeconds: Math.round(prog.RECONCILE_INTERVAL_MS / 1000),
      refreshMinutes: Math.round(prog.REFRESH_INTERVAL_MS / 60000),
      feedSource: this.settings.feedSource,
      lists,
      onChangeMinHours: (hours) =>
        void this.settings.setMinTimeWindowMs(hours * HOUR_MS),
      onChangeFirstPaintPercent: (percent) =>
        void this.settings.setFirstPaintFraction(percent / 100),
      onChangeReconcileSeconds: (seconds) =>
        void this.settings.setReconcileIntervalMs(seconds * 1000),
      onChangeRefreshMinutes: (minutes) =>
        void this.settings.setRefreshIntervalMs(minutes * 60000).then(() => this.scheduler.start(
          this.settings.progressiveKnobs.REFRESH_INTERVAL_MS,
          () => this.refreshFeed(),
        )),
      onChangeFeedSource: (source) => void this.settings.setFeedSource(source),
      onLogout: () => void this.handleLogout(),
    });
    this.root
      .querySelector<HTMLButtonElement>("#settings-btn")
      ?.addEventListener("click", () => dialog.open());
  }

  /** Wire the header Interests button to the topic-tree priority editor. */
  private installInterests(): void {
    const dialog = new InterestsDialog(this.root, {
      loadTree: () => this.topicStore.getTree(),
      onChangeInterest: (id, value) => void this.topicStore.setInterest(id, value),
      onToggleLock: (id, locked) => void this.topicStore.setLocked(id, locked),
    });
    this.root
      .querySelector<HTMLButtonElement>("#interests-btn")
      ?.addEventListener("click", () => void dialog.open());
  }

  private renderError(err: unknown): void {
    const container = this.root.querySelector<HTMLElement>("#tile-wall");
    if (!container) return;
    const message = err instanceof Error ? err.message : String(err);
    container.innerHTML = `
      <section class="session">
        <h2 class="session__title">${escapeHtml(getStrings().app.timelineErrorTitle)}</h2>
        <p class="session__instance">${escapeHtml(message)}</p>
      </section>`;
  }

  private async handleLogout(): Promise<void> {
    log.info("logging out");
    this.scheduler.stop();
    this.dashboard?.stop();
    await this.auth.logout();
    location.reload(); // re-boot; `start` finds no session and shows login
  }
}
