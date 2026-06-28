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
import { DEFAULT_RANKING_KNOBS } from "../config/settings.js";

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
      // TODO (Phase 1B): render the login view and run `this.auth` before continuing.
      void this.auth;
      return;
    }

    const dashboard = new Dashboard(this.root, this.buildPipeline(instance));
    await dashboard.start();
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
