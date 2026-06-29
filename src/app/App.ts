import { bootstrapPlatform, type Platform } from "./Bootstrap.js";
import { OAuthClient } from "../auth/OAuthClient.js";
import { MastodonApi } from "../mastodon/MastodonApi.js";
import { Pipeline } from "../pipeline/Pipeline.js";
import { TimelineSource } from "../pipeline/stages/TimelineSource.js";
import { Deduplicator } from "../pipeline/stages/Deduplicator.js";
import { ContentFilter } from "../pipeline/stages/ContentFilter.js";
import { MetadataEnricher } from "../pipeline/stages/MetadataEnricher.js";
import { TopicTagger } from "../pipeline/stages/TopicTagger.js";
import { Ranker } from "../pipeline/stages/Ranker.js";
import { TagNormalizer } from "../topics/TagNormalizer.js";
import { CooccurrenceStore } from "../topics/CooccurrenceStore.js";
import { TopicStore } from "../topics/TopicStore.js";
import { TopicHierarchy } from "../topics/TopicHierarchy.js";
import { TopicScorer } from "../topics/TopicScorer.js";
import { OutletBaselineStore } from "../pipeline/OutletBaselineStore.js";
import { FediLogin } from "../ui/FediLogin.js";
import { Dashboard } from "../ui/Dashboard.js";
import { SettingsDialog } from "../ui/SettingsDialog.js";
import { InterestsDialog } from "../ui/InterestsDialog.js";
import { SettingsStore } from "./SettingsStore.js";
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
  private readonly settings: SettingsStore;
  /** Shared between the pipeline (writes the tree) and the Interests panel. */
  private readonly topicStore: TopicStore;
  /** Set once a run starts; read by the dev debug hook. */
  private dashboard?: Dashboard;

  constructor(private readonly root: HTMLElement) {
    this.platform = bootstrapPlatform();
    this.auth = new OAuthClient(this.platform.net, this.platform.storage);
    this.settings = new SettingsStore(this.platform.storage);
    this.topicStore = new TopicStore(this.platform.storage);
  }

  async start(): Promise<void> {
    log.info("app starting");
    this.applyShellStrings();
    this.installDebug();
    const redirectUri = this.redirectUri();

    // OAuth redirect return: exchange the `?code` for a token, then clean the URL.
    const code = new URL(location.href).searchParams.get("code");
    if (code) {
      log.info("OAuth redirect detected; completing login");
      try {
        await this.auth.completeLogin(code, redirectUri);
      } catch (err) {
        log.error("completeLogin failed", err);
      }
      history.replaceState({}, "", redirectUri);
    }

    const session = await this.auth.currentSession();
    if (!session) {
      this.showLogin(redirectUri);
      return;
    }

    // Logged in: load the timeline into the tile wall.
    await this.runDashboard(session.instance);
  }

  /**
   * Dev-page redirect target: the origin root, stable whether the page is
   * opened at `/` or `/index.html` (the registered, authorize, and token
   * redirect_uri must all match exactly).
   */
  private redirectUri(): string {
    return `${location.origin}/`;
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

  private showLogin(redirectUri: string): void {
    log.info("no session; showing login");
    const login = new FediLogin(this.root, (instance) => {
      void this.beginLogin(instance, redirectUri, login);
    });
    login.render();
  }

  private async beginLogin(
    instance: string,
    redirectUri: string,
    login: FediLogin,
  ): Promise<void> {
    try {
      login.setStatus("pending", format(getStrings().login.connecting, { instance }));
      const url = await this.auth.beginLogin(instance, redirectUri);
      location.assign(url); // full-page redirect to the instance's authorize page
    } catch (err) {
      log.error("beginLogin failed", err);
      login.setStatus("error", err instanceof Error ? err.message : String(err));
    }
  }

  private async runDashboard(instance: string): Promise<void> {
    await this.settings.load();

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

    const prog = this.settings.progressiveKnobs;
    const dashboard = new Dashboard(this.root, this.buildPipeline(instance), {
      fraction: prog.FIRST_PAINT_FRACTION,
      reconcileMs: prog.RECONCILE_INTERVAL_MS,
      timeoutMs: getConfig().progressive.FIRST_PAINT_TIMEOUT_MS,
    });
    this.dashboard = dashboard;
    try {
      await dashboard.start();
    } catch (err) {
      log.error("dashboard failed", err);
      this.renderError(err);
    }
  }

  /** Wire the header Settings button to a dialog holding settings + logout. */
  private installSettings(lists: MastodonList[]): void {
    const prog = this.settings.progressiveKnobs;
    const dialog = new SettingsDialog(this.root, {
      minHours: this.settings.feedKnobs.MIN_TIME_WINDOW_MS / HOUR_MS,
      firstPaintPercent: Math.round(prog.FIRST_PAINT_FRACTION * 100),
      reconcileSeconds: Math.round(prog.RECONCILE_INTERVAL_MS / 1000),
      feedSource: this.settings.feedSource,
      lists,
      onChangeMinHours: (hours) =>
        void this.settings.setMinTimeWindowMs(hours * HOUR_MS),
      onChangeFirstPaintPercent: (percent) =>
        void this.settings.setFirstPaintFraction(percent / 100),
      onChangeReconcileSeconds: (seconds) =>
        void this.settings.setReconcileIntervalMs(seconds * 1000),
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
    await this.auth.logout();
    location.assign(this.redirectUri());
  }

  /** Builds the pipeline for the authenticated instance. */
  private buildPipeline(instance: string): Pipeline {
    const api = new MastodonApi(this.platform.net, instance);
    const cooccurrence = new CooccurrenceStore(this.platform.storage);
    const topicStore = this.topicStore;
    const hierarchy = new TopicHierarchy(topicStore, cooccurrence, getConfig().topics);
    return new Pipeline({
      source: new TimelineSource(
        api,
        this.settings.feedSource,
        this.settings.feedKnobs.MIN_TIME_WINDOW_MS,
      ),
      dedup: new Deduplicator(),
      filter: new ContentFilter(),
      enricher: new MetadataEnricher(this.platform.net),
      tagger: new TopicTagger(new TagNormalizer(), cooccurrence, topicStore),
      ranker: new Ranker(getConfig().ranking),
      baselines: new OutletBaselineStore(this.platform.storage),
      hierarchy,
      topicScorer: new TopicScorer(hierarchy, cooccurrence),
    });
  }
}
