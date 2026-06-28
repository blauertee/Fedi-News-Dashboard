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
import { Dashboard } from "../ui/Dashboard.js";
import { FoundationCheck, type CheckResult } from "./FoundationCheck.js";
import { DEFAULT_RANKING_KNOBS } from "../config/settings.js";
import { escapeHtml } from "../util/url.js";

/**
 * Application entry point. Owns the lifecycle: bootstrap the platform, ensure
 * the user is authenticated, assemble the pipeline, and render the dashboard.
 */
export class App {
  private readonly platform: Platform;
  private readonly auth: OAuthClient;

  constructor(private readonly root: HTMLElement) {
    this.platform = bootstrapPlatform();
    this.auth = new OAuthClient(this.platform.net, this.platform.storage);
  }

  async start(): Promise<void> {
    const instance = await this.platform.storage.get<string>("SECRET", "instance");
    if (!instance) {
      // Phase 1A: no account yet — prove the two seams work end-to-end so the
      // dev page is self-verifying. Phase 1B replaces this branch with the login
      // view (`FediLogin` -> `this.auth`).
      void this.auth;
      const results = await new FoundationCheck(this.platform).run();
      this.renderFoundationCheck(results);
      return;
    }

    const dashboard = new Dashboard(this.root, this.buildPipeline(instance));
    await dashboard.start();
  }

  /** Phase-1A only: paint the seam self-check into the shell. */
  private renderFoundationCheck(results: CheckResult[]): void {
    const container = this.root.querySelector<HTMLElement>("#tile-wall");
    if (!container) return;
    const rows = results
      .map(
        (r) => `<li class="foundation-check__row" data-ok="${r.ok}">
          <span class="foundation-check__mark">${r.ok ? "&#10003;" : "&#10007;"}</span>
          <span class="foundation-check__name">${escapeHtml(r.name)}</span>
          <span class="foundation-check__detail">${escapeHtml(r.detail)}</span>
        </li>`,
      )
      .join("");
    const allOk = results.every((r) => r.ok);
    container.innerHTML = `
      <section class="foundation-check" data-all-ok="${allOk}">
        <h2 class="foundation-check__title">Foundation self-check (Phase 1A)</h2>
        <ul class="foundation-check__list">${rows}</ul>
        <p class="foundation-check__note">Sign-in replaces this in Phase 1B.</p>
      </section>`;
  }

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
