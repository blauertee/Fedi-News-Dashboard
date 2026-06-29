import type { Platform } from "./Bootstrap.js";
import type { SettingsStore } from "./SettingsStore.js";
import type { TopicStore } from "../topics/TopicStore.js";
import type { NewsItem } from "../domain/models.js";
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
import { TopicHierarchy } from "../topics/TopicHierarchy.js";
import { TopicScorer } from "../topics/TopicScorer.js";
import { OutletBaselineStore } from "../pipeline/OutletBaselineStore.js";
import { getConfig } from "../config/Config.js";
import { createLogger } from "../util/log.js";

const log = createLogger("refresh");

/**
 * Builds and runs the pipeline. Deliberately **DOM-free**: it produces and ranks
 * `NewsItem`s and nothing more, so the same unit can drive both the dev-page
 * refresh loop and a future browser-extension background service worker (which
 * has no DOM — it would call `refresh()` on a `chrome.alarms` tick and write the
 * result to the wall cache for the popup to paint). The view layer (Dashboard)
 * consumes what this returns.
 */
export class FeedRefresher {
  constructor(
    private readonly platform: Platform,
    private readonly settings: SettingsStore,
    private readonly topicStore: TopicStore,
    private readonly instance: string,
  ) {}

  /** A fresh pipeline (stages rebuilt per run; persistent stores reload state). */
  buildPipeline(): Pipeline {
    const api = new MastodonApi(this.platform.net, this.instance);
    const cooccurrence = new CooccurrenceStore(this.platform.storage);
    const hierarchy = new TopicHierarchy(this.topicStore, cooccurrence, getConfig().topics);
    return new Pipeline({
      source: new TimelineSource(
        api,
        this.settings.feedSource,
        this.settings.feedKnobs.MIN_TIME_WINDOW_MS,
      ),
      dedup: new Deduplicator(),
      filter: new ContentFilter(),
      enricher: new MetadataEnricher(this.platform.net),
      tagger: new TopicTagger(new TagNormalizer(), cooccurrence, this.topicStore),
      ranker: new Ranker(getConfig().ranking),
      baselines: new OutletBaselineStore(this.platform.storage),
      hierarchy,
      topicScorer: new TopicScorer(hierarchy, cooccurrence),
    });
  }

  /**
   * Run the pipeline and return only the **new** ranked items — those whose
   * canonical URL is not in `knownUrls`. Skipping known URLs (in the pipeline,
   * before the engagement fold) keeps the rolling baseline correct and makes a
   * refresh purely additive. With an empty `knownUrls` this is a full load.
   */
  async refresh(knownUrls: Set<string> = new Set()): Promise<NewsItem[]> {
    const items: NewsItem[] = [];
    for await (const event of this.buildPipeline().run({ knownUrls })) {
      if (event.type === "settled" && event.item) items.push(event.item);
    }
    log.info("refresh complete", { known: knownUrls.size, new: items.length });
    return items;
  }
}
