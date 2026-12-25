import type { NetFacade } from "../platform/net/NetFacade.js";
import type {
  Account,
  MastodonStatus,
  MediaAttachment,
  PreviewCard,
} from "../domain/models.js";
import { HttpError, RateLimitedError } from "../platform/net/NetErrors.js";
import type { NetResponse } from "../platform/net/NetBackend.js";
import { getConfig } from "../config/Config.js";
import { createLogger } from "../util/log.js";

const log = createLogger("mastodon");

/** Feed source: the home timeline, or a specific Mastodon list. */
export type FeedSource =
  | { kind: "home" }
  | { kind: "list"; listId: string };

/** A Mastodon list the user owns (id + display title). */
export interface MastodonList {
  id: string;
  title: string;
}

/**
 * Thin wrapper over the subset of the Mastodon API the dashboard uses. All
 * requests go through the authenticated `NetFacade.api()`, so the token is
 * touched in exactly one place (and rate limits are honoured in one place).
 * Non-2xx responses throw `HttpError` (with the status), so callers can tell a
 * deleted status (404) from a transient failure; a 429 throws `RateLimitedError`
 * carrying when the shared gate reopens. No answer at all surfaces as the
 * facade's `NetworkError` — every failure is a typed `AppError`.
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
    if (!res.ok) this.fail(res, "verify_credentials");
    return mapAccount(await res.json<RawAccount>());
  }

  /** `GET /api/v1/lists` — the user's Mastodon lists (for list-mode feed). */
  async lists(): Promise<MastodonList[]> {
    const res = await this.net.api({
      url: this.url("/api/v1/lists"),
      responseType: "json",
    });
    if (!res.ok) this.fail(res, "lists");
    const raw = await res.json<RawList[]>();
    return raw.map((l) => ({ id: l.id, title: l.title }));
  }

  /**
   * Fetch one page of the chosen feed source. `sinceId` bounds the newest
   * already-seen status; `maxId` pages backwards for time-window backfill.
   */
  async timeline(
    source: FeedSource,
    opts: { sinceId?: string; maxId?: string } = {},
  ): Promise<MastodonStatus[]> {
    const path =
      source.kind === "list"
        ? `/api/v1/timelines/list/${source.listId}`
        : "/api/v1/timelines/home";
    const params = new URLSearchParams({
      limit: String(getConfig().mastodon.timelinePageLimit),
    });
    if (opts.sinceId) params.set("since_id", opts.sinceId);
    if (opts.maxId) params.set("max_id", opts.maxId);

    log.debug("fetching timeline", { path, ...opts });
    const res = await this.net.api({
      url: this.url(`${path}?${params.toString()}`),
      responseType: "json",
    });
    if (!res.ok) this.fail(res, "timeline");
    const raw = await res.json<RawStatus[]>();
    log.info("timeline fetched", { count: raw.length });
    return raw.map(mapStatus);
  }

  /** `GET /api/v1/statuses/:id` — one status with its current interaction counts. */
  async status(id: string): Promise<MastodonStatus> {
    const res = await this.net.api({
      url: this.url(`/api/v1/statuses/${id}`),
      responseType: "json",
    });
    if (!res.ok) this.fail(res, "status");
    return mapStatus(await res.json<RawStatus>());
  }

  /**
   * Resolve the original an Announce (boost) points at. On the home timeline
   * Mastodon already embeds the boosted status under `reblog`, so no extra
   * fetch is needed — we just unwrap it.
   */
  async resolveAnnounce(status: MastodonStatus): Promise<MastodonStatus> {
    return status.reblog ?? status;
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

  /** Throw the typed error for a non-2xx answer. */
  private fail(res: NetResponse, what: string): never {
    if (res.status === 429) {
      throw new RateLimitedError(this.instance, this.net.rateLimits.blockedUntil(this.instance) || Date.now());
    }
    throw new HttpError(`${what} failed: HTTP ${res.status}`, res.status);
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

interface RawList {
  id: string;
  title: string;
}

interface RawCard {
  type: string;
  url: string;
  title: string;
  description: string;
  image: string | null;
  provider_name: string;
  html?: string | null;
  embed_url?: string | null;
  width?: number | null;
  height?: number | null;
}

interface RawMedia {
  type: string;
  url: string;
  preview_url?: string | null;
  remote_url?: string | null;
  meta?: {
    original?: { width?: number; height?: number; duration?: number } | null;
    width?: number;
    height?: number;
    duration?: number;
  } | null;
}

interface RawStatus {
  id: string;
  uri: string;
  url: string | null;
  created_at: string;
  content: string;
  favourites_count: number;
  reblogs_count: number;
  card: RawCard | null;
  tags: { name: string }[] | null;
  reblog: RawStatus | null;
  media_attachments: RawMedia[];
  account: RawAccount;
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

function mapCard(c: RawCard): PreviewCard {
  return {
    type: c.type as PreviewCard["type"],
    url: c.url,
    title: c.title,
    description: c.description,
    image: c.image ?? null,
    providerName: c.provider_name ?? "",
    html: c.html ?? "",
    embedUrl: c.embed_url ?? "",
    width: num(c.width),
    height: num(c.height),
  };
}

function mapMedia(m: RawMedia): MediaAttachment {
  const original = m.meta?.original ?? m.meta ?? {};
  return {
    type: m.type as MediaAttachment["type"],
    url: m.url,
    previewUrl: m.preview_url ?? null,
    remoteUrl: m.remote_url ?? null,
    width: num(original.width),
    height: num(original.height),
    durationSec: num(original.duration),
  };
}

/** A finite, non-negative number from loosely typed JSON, else 0. */
function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0;
}

function mapStatus(s: RawStatus): MastodonStatus {
  return {
    id: s.id,
    uri: s.uri,
    url: s.url,
    createdAt: s.created_at,
    content: s.content ?? "",
    favouritesCount: s.favourites_count,
    reblogsCount: s.reblogs_count,
    card: s.card ? mapCard(s.card) : null,
    hashtags: (s.tags ?? []).map((t) => t.name),
    reblog: s.reblog ? mapStatus(s.reblog) : null,
    mediaAttachments: (s.media_attachments ?? []).map(mapMedia),
    account: mapAccount(s.account),
  };
}
