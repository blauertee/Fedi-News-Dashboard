import type { NetFacade } from "../platform/net/NetFacade.js";
import type { Account, MastodonStatus } from "../domain/models.js";

/** Feed source: the home timeline, or a specific Mastodon list. */
export type FeedSource =
  | { kind: "home" }
  | { kind: "list"; listId: string };

/**
 * Thin wrapper over the subset of the Mastodon API the dashboard uses. All
 * requests go through the authenticated `NetFacade.api()`, so the token is
 * touched in exactly one place.
 */
export class MastodonApi {
  constructor(
    private readonly net: NetFacade,
    private readonly instance: string,
  ) {}

  /** `GET /api/v1/accounts/verify_credentials` — the logged-in account. */
  async verifyCredentials(): Promise<Account> {
    const res = await this.net.api({
      url: this.url("/api/v1/accounts/verify_credentials"),
      responseType: "json",
    });
    if (!res.ok) throw new Error(`verify_credentials failed: HTTP ${res.status}`);
    return mapAccount(await res.json<RawAccount>());
  }

  /** Incremental fetch (`since_id` deltas) of the chosen feed source. */
  async timeline(
    _source: FeedSource,
    _sinceId?: string,
  ): Promise<MastodonStatus[]> {
    void this.net;
    throw new Error("MastodonApi.timeline not implemented (Phase 1B)");
  }

  /** Resolve the remote object an Announce (boost) points at. */
  async resolveAnnounce(_status: MastodonStatus): Promise<MastodonStatus> {
    throw new Error("MastodonApi.resolveAnnounce not implemented (Phase 1B)");
  }

  /** `POST /api/v1/accounts/:id/follow`. */
  async follow(_accountId: string): Promise<void> {
    throw new Error("MastodonApi.follow not implemented (Phase 1F)");
  }

  /** `POST /api/v1/lists/:list_id/accounts` (must follow first). */
  async addToList(_listId: string, _accountId: string): Promise<void> {
    throw new Error("MastodonApi.addToList not implemented (Phase 1F)");
  }

  /** Resolve an account (webfinger / public account API) for follower counts. */
  async account(_acct: string): Promise<Account> {
    throw new Error("MastodonApi.account not implemented (Phase 1F)");
  }

  private url(path: string): string {
    return `https://${this.instance}${path}`;
  }
}

/** The subset of a Mastodon account JSON the dashboard reads. */
interface RawAccount {
  id: string;
  acct: string;
  display_name: string;
  url: string;
  followers_count: number;
}

function mapAccount(a: RawAccount): Account {
  return {
    id: a.id,
    acct: a.acct,
    displayName: a.display_name,
    url: a.url,
    followersCount: a.followers_count,
  };
}
