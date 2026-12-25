import type { MastodonApi } from "../../mastodon/MastodonApi.js";
import type { MastodonStatus } from "../../domain/models.js";
import { TimelineSource } from "./TimelineSource.js";

/**
 * Pipeline stage 1 for statuses fetched elsewhere — a newly followed account's
 * recent posts (`app/SourceSeeder.ts`). Yields the given statuses (boosts
 * resolved, like the timeline) so they take exactly the timeline's path
 * through filter, enrichment, tagging and ranking. It never pages and earns
 * no cursor: `newestId` / `oldestId` stay unset.
 */
export class StatusListSource extends TimelineSource {
  constructor(
    private readonly listApi: MastodonApi,
    private readonly statuses: MastodonStatus[],
  ) {
    super(listApi, { kind: "home" }, 0);
  }

  override async *fetch(): AsyncGenerator<MastodonStatus> {
    for (const status of this.statuses) {
      yield status.reblog ? await this.listApi.resolveAnnounce(status) : status;
    }
  }
}
