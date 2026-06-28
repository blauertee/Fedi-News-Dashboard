import type { FeedSource, MastodonApi } from "../../mastodon/MastodonApi.js";
import type { MastodonStatus } from "../../domain/models.js";

/**
 * Pipeline stage 1. Pulls Create + Announce statuses from the chosen feed
 * source and resolves boosts, so "articles boosted by actors" are included.
 */
export class TimelineSource {
  constructor(
    private readonly api: MastodonApi,
    private readonly source: FeedSource,
  ) {}

  async *fetch(sinceId?: string): AsyncGenerator<MastodonStatus> {
    const statuses = await this.api.timeline(this.source, sinceId);
    for (const status of statuses) {
      yield status.reblog ? await this.api.resolveAnnounce(status) : status;
    }
  }
}
