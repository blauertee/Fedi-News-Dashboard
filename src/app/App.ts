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
  private readonly scheduler = new RefreshScheduler();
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

    // Warm start: paint cached tiles (even day-old ones) instantly — no loading
    // screen. Whether we ALSO fetch now depends on how long ago the feed was
    // last fetched: on a quick reload within the refresh interval we keep the
    // cached wall and defer the fetch, so reloading never re-hits the API more
    // often than the interval. Cold start (no cache) always fetches. Stale tiles
    // are pruned only once a refresh brings fresher content.
    const interval = this.settings.progressiveKnobs.REFRESH_INTERVAL_MS;
    const lastFetchAt = await this.wallCache.loadLastFetch();
    const sinceLastFetch = lastFetchAt == null ? Infinity : Date.now() - lastFetchAt;
    const withinInterval = interval > 0 && sinceLastFetch < interval;
    let didFetch = true;
    try {
      const cached = await this.wallCache.load();
      if (cached.length > 0) {
        log.info("warm start from cache", { tiles: cached.length });
        dashboard.seed(cached);
        if (withinInterval) {
          didFetch = false;
          log.info("reload within refresh interval; deferring fetch", {
            sinceLastFetchMs: Math.round(sinceLastFetch),
            intervalMs: interval,
          });
        } else {
          await this.refreshFeed();
        }
      } else {
        await dashboard.load(this.refresher.buildPipeline());
        await this.wallCache.saveLastFetch();
      }
    } catch (err) {
      log.error("dashboard failed", err);
      this.renderError(err);
      return;
    }

    // If we deferred the fetch, schedule the first tick for when the interval
    // since the last fetch elapses; otherwise use the normal full interval.
    this.startScheduler(didFetch ? undefined : Math.max(0, interval - sinceLastFetch));
  }

  /**
   * One background tick — two independent steps: (1) the pipeline fetches new
   * items, (2) the stats updater re-scores existing tiles from their live
   * Fediverse status. Errors are swallowed (logged) so a failed refresh never
   * tears down the cached wall — the user keeps yesterday's tiles.
   */
  private async refreshFeed(): Promise<void> {
    const dashboard = this.dashboard;
    if (!dashboard || !this.refresher || !this.statsUpdater) return;
    try {
      // Fetch new items first (this folds them into the baseline), then re-score
      // existing tiles — passing the statuses the timeline already returned for
      // known URLs so the updater only re-fetches the gaps. Sequential so the
      // updater never reads the topic tree / baseline mid-write.
      const { newItems, knownStatuses } = await this.refresher.refresh(dashboard.knownUrls());
      const updated = await this.statsUpdater.update(dashboard.currentItems, knownStatuses);
      dashboard.applyUpdates(updated);
      dashboard.appendItems(newItems);
      if (newItems.length > 0 || updated.length > 0) dashboard.pruneExpired();
      // Record the fetch so a reload within the interval can skip re-fetching.
      await this.wallCache.saveLastFetch();
    } catch (err) {
      log.warn("background refresh failed (keeping current wall)", err);
    }
  }

  /**
   * (Re)start the periodic refresh from the current saved interval.
   * `initialDelayMs` overrides when the first tick fires (default: a full
   * interval); the reload-within-interval path passes the remaining time.
   */
  private startScheduler(initialDelayMs?: number): void {
    const interval = this.settings.progressiveKnobs.REFRESH_INTERVAL_MS;
    this.scheduler.start(interval, () => this.refreshFeed(), initialDelayMs ?? interval);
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
        void this.settings.setRefreshIntervalMs(minutes * 60000).then(() => this.startScheduler()),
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
