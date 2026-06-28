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
import { FediLogin } from "../ui/FediLogin.js";
import { DEFAULT_RANKING_KNOBS } from "../config/settings.js";
import { escapeHtml } from "../util/url.js";
import { createLogger } from "../util/log.js";

const log = createLogger("app");

/**
 * Application entry point. Owns the lifecycle: bootstrap the platform, handle
 * the OAuth flow, and route to login or the (eventually) tile wall.
 */
export class App {
  private readonly platform: Platform;
  private readonly auth: OAuthClient;

  constructor(private readonly root: HTMLElement) {
    this.platform = bootstrapPlatform();
    this.auth = new OAuthClient(this.platform.net, this.platform.storage);
  }

  async start(): Promise<void> {
    log.info("app starting");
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

    // Logged in. The timeline + tile wall land next in 1B; for now prove the
    // token works by reading the account.
    await this.showLoggedIn(session.instance);
  }

  /**
   * Dev-page redirect target: the origin root, stable whether the page is
   * opened at `/` or `/index.html` (the registered, authorize, and token
   * redirect_uri must all match exactly).
   */
  private redirectUri(): string {
    return `${location.origin}/`;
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
      login.setStatus("pending", `Connecting to ${instance}…`);
      const url = await this.auth.beginLogin(instance, redirectUri);
      location.assign(url); // full-page redirect to the instance's authorize page
    } catch (err) {
      log.error("beginLogin failed", err);
      login.setStatus("error", err instanceof Error ? err.message : String(err));
    }
  }

  private async showLoggedIn(instance: string): Promise<void> {
    const api = new MastodonApi(this.platform.net, instance);
    let who = `(account on ${instance})`;
    try {
      const account = await api.verifyCredentials();
      who = `${account.displayName || account.acct} (@${account.acct})`;
      log.info("verified credentials", {
        acct: account.acct,
        followers: account.followersCount,
      });
    } catch (err) {
      log.error("verify_credentials failed", err);
    }
    this.renderLoggedIn(instance, who);
  }

  private renderLoggedIn(instance: string, who: string): void {
    const container = this.root.querySelector<HTMLElement>("#tile-wall");
    if (!container) return;
    container.innerHTML = `
      <section class="session">
        <h2 class="session__title">Logged in</h2>
        <p class="session__who">${escapeHtml(who)}</p>
        <p class="session__instance">on ${escapeHtml(instance)}</p>
        <p class="session__note">Timeline &amp; tiles arrive next (1B).</p>
        <button class="btn session__logout" id="logout-btn" type="button">Log out</button>
      </section>`;
    container
      .querySelector<HTMLButtonElement>("#logout-btn")
      ?.addEventListener("click", () => void this.handleLogout());
  }

  private async handleLogout(): Promise<void> {
    log.info("logging out");
    await this.auth.logout();
    location.assign(this.redirectUri());
  }

  /**
   * Staged for the next 1B step (timeline → tile wall); not yet wired into the
   * lifecycle. Builds the pipeline for the authenticated instance.
   */
  private buildPipeline(instance: string): Pipeline {
    const api = new MastodonApi(this.platform.net, instance);
    const cooccurrence = new CooccurrenceStore(this.platform.storage);
    return new Pipeline({
      source: new TimelineSource(api, { kind: "home" }),
      dedup: new Deduplicator(),
      filter: new ContentFilter(),
      enricher: new MetadataEnricher(this.platform.net),
      tagger: new TopicTagger(new TagNormalizer(), cooccurrence),
      ranker: new Ranker(DEFAULT_RANKING_KNOBS),
    });
  }
}
