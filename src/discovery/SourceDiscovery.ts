import type { WikidataClient } from "./WikidataClient.js";
import type { RelMeSweeper, VerifiedHandle } from "./RelMeSweeper.js";
import type { MastodonApi } from "../mastodon/MastodonApi.js";

export interface DiscoveredOutlet extends VerifiedHandle {
  accountId: string;
  followersCount: number;
}

/**
 * Orchestrates Discover: Wikidata -> domains -> rel="me" sweep -> resolve
 * follower counts. Yields outlets in arrival order (effectively random under
 * concurrency); the caller re-sorts to followers-desc as counts land.
 */
export class SourceDiscovery {
  constructor(
    private readonly wikidata: WikidataClient,
    private readonly sweeper: RelMeSweeper,
    private readonly api: MastodonApi,
  ) {}

  async *discover(_languageQids: string[]): AsyncGenerator<DiscoveredOutlet> {
    void this.wikidata;
    void this.sweeper;
    void this.api;
    // TODO (Phase 1F): newsDomains -> sweep -> account(handle) -> yield.
    return;
  }
}
