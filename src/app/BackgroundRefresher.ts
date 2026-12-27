import type { Platform } from "./Bootstrap.js";
import { SettingsStore } from "./SettingsStore.js";
import { BlockedOutletStore } from "./BlockedOutletStore.js";
import { DismissedStore } from "./DismissedStore.js";
import { FeedRefresher } from "./FeedRefresher.js";
import { StatsUpdater } from "./StatsUpdater.js";
import { WallCacheStore } from "./WallCacheStore.js";
import { EditionStore } from "./EditionStore.js";
import { NewsPool } from "./NewsPool.js";
import { runRefreshCycle } from "./RefreshCycle.js";
import { REFRESH_LOCK, WALL_CHANNEL, type WallMessage } from "./RefreshProtocol.js";
import {
  INITIAL_STATE,
  afterRun,
  decide,
  isDue,
  nextCheckAt,
  type BackgroundDecision,
  type BackgroundInputs,
  type BackgroundState,
  type IdleState,
  type RunOutcome,
} from "./BackgroundPolicy.js";
import { OAuthClient, type Session } from "../auth/OAuthClient.js";
import { TopicStore } from "../topics/TopicStore.js";
import { withDeadline, throwIfAborted } from "../platform/sync/Deadline.js";
import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import type { NetFacade } from "../platform/net/NetFacade.js";
import { toAppError, retryAtOf } from "../platform/net/NetErrors.js";
import { createStartPageServices } from "../startpage/services.js";
import { MastodonApi } from "../mastodon/MastodonApi.js";
import { HashtagController } from "../hashtags/HashtagController.js";
import { getConfig } from "../config/Config.js";
import { createLogger } from "../util/log.js";

const log = createLogger("background");

/** The background's own state between wake-ups (see `BackgroundState`). */
const STATE_KEY = "backgroundRefreshState";
const STATE_REV = 1;

/** What the host context (the extension background) provides. */
export interface BackgroundEnv {
  platform: Platform;
  /** `idle.queryState(refresh.background.idleThresholdSeconds)`, or null without the API. */
  idleState: () => Promise<IdleState>;
  /** `navigator.onLine`. */
  online: () => boolean;
  /**
   * A cheap extension API call, made every `keepAliveMs` while a run is in
   * flight so the event page isn't suspended mid-run.
   */
  keepAlive?: () => void;
  now?: () => number;
}

export interface TickResult {
  decision: BackgroundDecision;
  outcome?: RunOutcome;
  /** When the next check should be (epoch ms), or null: fallback alarm only. */
  next: number | null;
}

/**
 * The extension background's refresh: on each wake-up (alarm, browser start,
 * back at the machine) decide from persisted state whether a refresh is due
 * (`BackgroundPolicy`), and if so run **the same cycle a tab runs**
 * (`runRefreshCycle`) on a `NewsPool` built from storage — under
 * `REFRESH_LOCK` taken with `ifAvailable` (a tab refreshing, loading older or
 * rebuilding wins; the background just looks again later) and the same
 * `refresh.scheduler.taskTimeoutMs` deadline. On success the pool, cursor and
 * timestamp are written and `refreshed` is posted on `WALL_CHANNEL`, exactly
 * as a tab would, so open tabs merge it and the next new tab paints it at
 * once. It runs less often than a tab and spends fewer requests — on like counts
 * and on pages that complete the time span together
 * (`refresh.background.minIntervalMs`, `requestBudget`, `backfillPages`).
 *
 * Failures are quiet: no notification, just a back-off persisted in CACHE; the
 * next tab that opens still finds the refresh due and its status bar reports
 * whatever is wrong (offline, "Sign in again", rate limited). DOM-free apart
 * from what the pipeline needs (`DOMParser` in the enricher) — which is why
 * only the Firefox event page runs it (see ext/background-firefox.ts).
 */
export class BackgroundRefresher {
  private readonly wallCache: WallCacheStore;
  private readonly now: () => number;
  private running = false;

  constructor(private readonly env: BackgroundEnv) {
    this.wallCache = new WallCacheStore(env.platform.storage);
    this.now = env.now ?? Date.now;
  }

  /** One wake-up. Never throws; `trigger` is for the log only. */
  async tick(trigger: string): Promise<TickResult> {
    if (this.running) return { decision: { run: false, reason: "notDue" }, next: null };
    this.running = true;
    try {
      return await this.tickOnce(trigger);
    } catch (err) {
      // Storage unavailable or similar: try again on the fallback alarm.
      log.warn("background tick failed", { trigger, err: String(err) });
      return { decision: { run: false, reason: "backoff" }, next: null };
    } finally {
      this.running = false;
    }
  }

  private async tickOnce(trigger: string): Promise<TickResult> {
    const { storage, net } = this.env.platform;
    // This page isn't reloaded when a settings file replaces the profile. Every
    // run reads all of it anew; one that a replacement overtakes fails and keeps nothing.
    storage.renewProfile();
    const settings = new SettingsStore(storage);
    await settings.load();
    const session = await new OAuthClient(net, storage).currentSession();
    const state = await this.loadState();
    const inputs: BackgroundInputs = {
      now: this.now(),
      enabled: settings.backgroundRefresh,
      signedIn: session !== null,
      intervalMs: settings.progressiveKnobs.REFRESH_INTERVAL_MS,
      lastRefreshAt: await this.wallCache.loadLastFetch(),
      online: this.env.online(),
      idle: null,
      state,
    };
    let decision = decide(inputs);
    // Ask the OS about the user only when everything else says go.
    if (decision.run) {
      inputs.idle = await this.env.idleState();
      decision = decide(inputs);
    }
    if (!decision.run || !session) {
      const next = nextCheckAt(inputs, decision);
      log.info("background check: skip", { trigger, reason: decision.run ? "signedOut" : decision.reason });
      return { decision, next };
    }

    log.info("background check: refreshing", { trigger });
    const outcome = await this.run(settings, session, inputs.intervalMs);
    const after = afterRun(state, outcome, this.now(), inputs.intervalMs);
    await this.saveState(after.state);
    log.info("background refresh finished", { trigger, outcome: outcome.type });
    return { decision, outcome, next: after.next };
  }

  /** One attempt under the lock and the deadline. */
  private async run(settings: SettingsStore, session: Session, intervalMs: number): Promise<RunOutcome> {
    const { platform } = this.env;
    const { instance } = session;
    const channel = platform.channel<WallMessage>(WALL_CHANNEL);
    const { taskTimeoutMs } = getConfig().refresh.scheduler;
    const { requestBudget, backfillPages } = getConfig().refresh.background;
    const keepAlive = this.env.keepAlive
      ? setInterval(this.env.keepAlive, getConfig().refresh.background.keepAliveMs)
      : null;
    // A logout in a tab wipes the cache while we fetch: never write it back. The
    // message can come late, so the stored session is what decides.
    const auth = new OAuthClient(platform.net, platform.storage);
    const stillSignedIn = async (): Promise<boolean> => {
      const now = await auth.currentSession();
      return now?.instance === instance && now.token === session.token;
    };
    const loggedOut = new AbortController();
    let pool: NewsPool | null = null;
    const unsubscribe = channel.subscribe((msg) => {
      if (msg.type === "stopBackground") loggedOut.abort();
      if (msg.type === "loggedOut") loggedOut.abort();
      else if (msg.type === "dismissed" && msg.dismissed) pool?.dismiss(msg.url);
    });
    try {
      const result = await platform.locks.run(
        REFRESH_LOCK,
        async () => {
          // A tab may have refreshed while we were deciding.
          if (!isDue(intervalMs, await this.wallCache.loadLastFetch(), this.now())) return null;
          const work = withDeadline(taskTimeoutMs, async (deadline) => {
            const signal = anySignal(deadline, loggedOut.signal);
            const platform = whileActive(this.env.platform, signal);
            const blocked = await new BlockedOutletStore(platform.storage).getBlocked();
            const dismissed = await new DismissedStore(platform.storage).load();
            const cached = await this.wallCache.load();
            const target = (pool = new NewsPool(cached, (d) => blocked.has(d), dismissed));
            const topicStore = new TopicStore(platform.storage);
            const cycle = await runRefreshCycle(
              {
                refresher: new FeedRefresher(platform, settings, topicStore, instance),
                statsUpdater: new StatsUpdater(platform, topicStore, instance),
                wallCache: new WallCacheStore(platform.storage),
                channel,
                stillSignedIn,
                startPage: createStartPageServices({
                  ...platform,
                  now: this.now,
                  onRegionPlaces: async () => {
                    await new EditionStore(platform.storage).outdate();
                    channel.post({ type: "region" });
                  },
                }),
                hashtags: new HashtagController({
                  api: new MastodonApi(platform.net, instance),
                  storage: platform.storage,
                  locks: platform.locks,
                  feedSource: () => settings.feedSource,
                  canFollow: () => auth.canFollow(),
                  onChanged: () => channel.post({ type: "hashtags" }),
                  now: this.now,
                }),
                now: this.now,
              },
              target,
              { signal, requestBudget, backfillPages },
            );
            log.info("background refresh committed", {
              new: cycle.newItems.length,
              updated: cycle.updated.length,
              requests: cycle.requests,
              stories: target.currentItems.length,
            });
            return cycle.at;
          });
          try {
            return await work;
          } finally {
            // Signed out in the middle of the writes: take them back while the
            // lock still keeps the next account's first load waiting.
            if (!(await stillSignedIn())) await this.wallCache.clear();
          }
        },
        { ifAvailable: true },
      );
      if (!result.acquired) return { type: "busy" };
      if (result.value === null) return { type: "skipped" };
      if (!(await stillSignedIn())) return { type: "signedOut" };
      return { type: "ran", at: result.value };
    } catch (err) {
      if (loggedOut.signal.aborted || !(await stillSignedIn())) {
        log.info("signed out during the background refresh; nothing kept");
        return { type: "signedOut" };
      }
      const error = toAppError(err);
      log.warn("background refresh failed", { kind: error.kind, err: String(err) });
      return { type: "failed", kind: error.kind, retryAt: retryAtOf(err) };
    } finally {
      unsubscribe();
      if (keepAlive) clearInterval(keepAlive);
    }
  }

  private async loadState(): Promise<BackgroundState> {
    const stored = await this.env.platform.storage.get<BackgroundState>("CACHE", STATE_KEY, STATE_REV);
    return stored ?? { ...INITIAL_STATE };
  }

  private async saveState(state: BackgroundState): Promise<void> {
    await this.env.platform.storage.set("CACHE", STATE_KEY, state, STATE_REV);
  }
}

/**
 * The platform for one run: once `signal` aborts, it sends no further request
 * and stores nothing more. The steps in between only notice an abandoned run at
 * their end, and a tab in that state is reloaded; this page lives on, and would
 * otherwise fetch article pages and write topics for an account that has signed
 * out — into a profile that was just wiped.
 */
function whileActive(platform: Platform, signal: AbortSignal): Platform {
  const { storage, net } = platform;
  const guardedStorage = Object.create(storage) as StorageFacade;
  guardedStorage.set = async (...args) => {
    throwIfAborted(signal);
    return storage.set(...args);
  };
  guardedStorage.delete = async (...args) => {
    throwIfAborted(signal);
    return storage.delete(...args);
  };
  const guardedNet = Object.create(net) as NetFacade;
  guardedNet.api = (req) => net.api({ ...req, signal });
  guardedNet.scrape = (req) => net.scrape({ ...req, signal });
  return { ...platform, storage: guardedStorage, net: guardedNet };
}

/** An AbortSignal that aborts when either input does. */
function anySignal(a: AbortSignal, b: AbortSignal): AbortSignal {
  const controller = new AbortController();
  const abort = (): void => controller.abort();
  if (a.aborted || b.aborted) abort();
  a.addEventListener("abort", abort, { once: true });
  b.addEventListener("abort", abort, { once: true });
  return controller.signal;
}
