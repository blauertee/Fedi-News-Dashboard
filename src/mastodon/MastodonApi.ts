import type { NetFacade } from "../platform/net/NetFacade.js";
import type {
  Account,
  MastodonStatus,
  MediaAttachment,
  PreviewCard,
} from "../domain/models.js";
import { AppError, HttpError, RateLimitedError } from "../platform/net/NetErrors.js";
import type { NetResponse } from "../platform/net/NetBackend.js";
import { getConfig } from "../config/Config.js";
import { createLogger } from "../util/log.js";
import {
  mapProfile,
  mapRelationship,
  nextMaxId,
  type FediProfile,
  type RawFullAccount,
  type RawRelationship,
  type Relationship,
} from "./accounts.js";
import { acctKey, sameAcct } from "./acct.js";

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

/** A hashtag as the server describes it (`GET /api/v1/tags/:name`, Mastodon 4.0+). */
export interface TagInfo {
  /** As it is usually written there, without `#`. */
  name: string;
  /** Use on this server per day, newest (today, still running) first. */
  history: { day: number; uses: number; accounts: number }[];
  /** Whether the user follows it; undefined when the server doesn't say. */
  following?: boolean;
}

/**
 * The user's server understood a follow but won't do it for this account (it is
 * blocked, blocks the user, has moved, or its server is blocked) — Mastodon's
 * other 403, next to "outside the authorized scopes". Asking for permission
 * again wouldn't change it.
 */
export class FollowRefusedError extends AppError {
  constructor(accountId: string) {
    super(`the server refuses to follow ${accountId}`, "rejected");
    this.name = "FollowRefusedError";
  }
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
  async verifyCredentials(): Promise<Account & { followingCount: number | null }> {
    const res = await this.net.api({
      url: this.url("/api/v1/accounts/verify_credentials"),
      responseType: "json",
    });
    if (!res.ok) this.fail(res, "verify_credentials");
    const own = await res.json<RawAccount & { following_count?: number }>();
    return { ...mapAccount(own, this.instance), followingCount: own.following_count ?? null };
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
    return raw.map((s) => mapStatus(s, this.instance));
  }

  /** `GET /api/v1/statuses/:id` — one status with its current interaction counts. */
  async status(id: string): Promise<MastodonStatus> {
    const res = await this.net.api({
      url: this.url(`/api/v1/statuses/${id}`),
      responseType: "json",
    });
    if (!res.ok) this.fail(res, "status");
    return mapStatus(await res.json<RawStatus>(), this.instance);
  }

  /**
   * Resolve the original an Announce (boost) points at. On the home timeline
   * Mastodon already embeds the boosted status under `reblog`, so no extra
   * fetch is needed — we just unwrap it, noting who boosted it.
   */
  async resolveAnnounce(status: MastodonStatus): Promise<MastodonStatus> {
    return status.reblog ? { ...status.reblog, boostedBy: status.account } : status;
  }

  // --- following (Discover) ---------------------------------------------
  // Reads need `read`; follow/unfollow need `write:follows` and list writes
  // `write:lists` — a token without them gets a 403 (`HttpError`, kind `auth`).

  /**
   * Find an account on the user's server by address, fetching it from its
   * home server if the server hasn't seen it yet
   * (`GET /api/v2/search?resolve=true&type=accounts`). Falls back to
   * `/api/v1/accounts/lookup` (known accounts only) when search isn't
   * available. Null when nothing matches: whatever the server answers, only the
   * account asked for is returned — same address, or the same profile page
   * (`profileUrl`; a server may know the account by its other address).
   */
  async resolveAccount(acct: string, profileUrl?: string): Promise<FediProfile | null> {
    const wanted = (a: FediProfile): boolean =>
      sameAcct(a.acct, acct, this.instance) || (!!profileUrl && sameUrl(a.url, profileUrl));
    const params = new URLSearchParams({ q: `@${acct}`, type: "accounts", resolve: "true", limit: "5" });
    const res = await this.net.api({ url: this.url(`/api/v2/search?${params.toString()}`), responseType: "json" });
    if (res.ok) {
      const body = await res.json<{ accounts?: RawFullAccount[] }>();
      const accounts = (body.accounts ?? []).map(mapProfile);
      return accounts.find(wanted) ?? null;
    }
    if (res.status !== 404 && res.status !== 400) this.fail(res, "search");
    const lookup = await this.net.api({
      url: this.url(`/api/v1/accounts/lookup?${new URLSearchParams({ acct }).toString()}`),
      responseType: "json",
    });
    if (lookup.status === 404) return null;
    if (!lookup.ok) this.fail(lookup, "lookup");
    const found = mapProfile(await lookup.json<RawFullAccount>());
    return wanted(found) ? found : null;
  }

  /** `GET /api/v1/accounts/relationships?id[]=…` — following / requested per id. */
  async relationships(ids: string[]): Promise<Relationship[]> {
    if (ids.length === 0) return [];
    const params = new URLSearchParams();
    for (const id of ids) params.append("id[]", id);
    const res = await this.net.api({
      url: this.url(`/api/v1/accounts/relationships?${params.toString()}`),
      responseType: "json",
    });
    if (!res.ok) this.fail(res, "relationships");
    return (await res.json<RawRelationship[]>()).map(mapRelationship);
  }

  /**
   * One page of whom `accountId` follows (`GET /api/v1/accounts/:id/following`),
   * newest follow first; `next` is the `max_id` of the following page, or null.
   */
  async following(
    accountId: string,
    opts: { limit: number; maxId?: string },
  ): Promise<{ accounts: FediProfile[]; next: string | null }> {
    const params = new URLSearchParams({ limit: String(opts.limit) });
    if (opts.maxId) params.set("max_id", opts.maxId);
    const res = await this.net.api({
      url: this.url(`/api/v1/accounts/${encodeURIComponent(accountId)}/following?${params.toString()}`),
      responseType: "json",
    });
    if (!res.ok) this.fail(res, "following");
    const accounts = (await res.json<RawFullAccount[]>()).map(mapProfile);
    return { accounts, next: nextMaxId(res.headers["link"]) };
  }

  /** `POST /api/v1/accounts/:id/follow` — `requested` for a locked account. */
  async follow(accountId: string): Promise<Relationship> {
    return this.postRelationship(accountId, "follow");
  }

  /** `POST /api/v1/accounts/:id/unfollow` (Mastodon also drops it from the user's lists). */
  async unfollow(accountId: string): Promise<Relationship> {
    return this.postRelationship(accountId, "unfollow");
  }

  /** `POST /api/v1/lists` — a new list owned by the user. */
  async createList(title: string): Promise<MastodonList> {
    const res = await this.net.api({
      url: this.url("/api/v1/lists"),
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title }),
      responseType: "json",
    });
    if (!res.ok) this.fail(res, "create list");
    const raw = await res.json<RawList>();
    return { id: raw.id, title: raw.title };
  }

  /**
   * `POST /api/v1/lists/:list_id/accounts` — the accounts must be followed
   * first. Mastodon answers 422 for one that is in the list already: fine too.
   */
  async addToList(listId: string, accountIds: string[]): Promise<void> {
    const res = await this.net.api({
      url: this.url(`/api/v1/lists/${encodeURIComponent(listId)}/accounts`),
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ account_ids: accountIds }),
      responseType: "json",
    });
    if (!res.ok && res.status !== 422) this.fail(res, "add to list");
  }

  /**
   * An account's recent posts (`GET /api/v1/accounts/:id/statuses`, no
   * replies) — fills the pool from a newly followed source, whose older posts
   * never reach the home timeline.
   */
  async accountStatuses(accountId: string, limit: number): Promise<MastodonStatus[]> {
    const params = new URLSearchParams({ limit: String(limit), exclude_replies: "true" });
    const res = await this.net.api({
      url: this.url(`/api/v1/accounts/${encodeURIComponent(accountId)}/statuses?${params.toString()}`),
      responseType: "json",
    });
    if (!res.ok) this.fail(res, "account statuses");
    return (await res.json<RawStatus[]>()).map((s) => mapStatus(s, this.instance));
  }

  // --- hashtags ------------------------------------------------------------
  // Mastodon 4.0+; other servers answer 404. Reading one is public, the list of
  // followed ones needs `read`, following `write:follows`.

  /** `GET /api/v1/tags/:name` — a week of use, and whether the user follows it. */
  tag(name: string): Promise<TagInfo> {
    return this.tagRequest(name, "", "GET");
  }

  /** `POST /api/v1/tags/:name/follow` — posts with it join the home timeline from now on. */
  followTag(name: string): Promise<TagInfo> {
    return this.tagRequest(name, "/follow", "POST");
  }

  /** `POST /api/v1/tags/:name/unfollow` — Mastodon also takes its posts out of the home timeline again. */
  unfollowTag(name: string): Promise<TagInfo> {
    return this.tagRequest(name, "/unfollow", "POST");
  }

  /** `GET /api/v1/followed_tags` — names, newest follow first; `complete` = that was all of them. */
  async followedTags(limit: number): Promise<{ names: string[]; complete: boolean }> {
    const params = new URLSearchParams({ limit: String(limit) });
    const res = await this.net.api({
      url: this.url(`/api/v1/followed_tags?${params.toString()}`),
      responseType: "json",
    });
    if (!res.ok) this.fail(res, "followed tags");
    const names = (await res.json<RawTag[]>()).map((t) => t.name);
    return { names, complete: nextMaxId(res.headers["link"]) === null };
  }

  /** `GET /api/v1/timelines/tag/:name` — the latest public posts with a hashtag. */
  async tagTimeline(name: string, limit: number): Promise<MastodonStatus[]> {
    const params = new URLSearchParams({ limit: String(limit) });
    const res = await this.net.api({
      url: this.url(`/api/v1/timelines/tag/${encodeURIComponent(name)}?${params.toString()}`),
      responseType: "json",
    });
    if (!res.ok) this.fail(res, "tag timeline");
    return (await res.json<RawStatus[]>()).map((s) => mapStatus(s, this.instance));
  }

  private async tagRequest(name: string, action: string, method: "GET" | "POST"): Promise<TagInfo> {
    const res = await this.net.api({
      url: this.url(`/api/v1/tags/${encodeURIComponent(name)}${action}`),
      method,
      responseType: "json",
    });
    if (!res.ok) this.fail(res, `tag${action || " lookup"}`);
    const raw = await res.json<RawTag>();
    return {
      name: raw.name,
      history: (raw.history ?? []).map((h) => ({ day: num(Number(h.day)), uses: num(Number(h.uses)), accounts: num(Number(h.accounts)) })),
      ...(typeof raw.following === "boolean" ? { following: raw.following } : {}),
    };
  }

  private async postRelationship(accountId: string, action: "follow" | "unfollow"): Promise<Relationship> {
    const res = await this.net.api({
      url: this.url(`/api/v1/accounts/${encodeURIComponent(accountId)}/${action}`),
      method: "POST",
      responseType: "json",
    });
    if (res.status === 403 && !/scope|permission/i.test(await res.text().catch(() => "scope"))) {
      throw new FollowRefusedError(accountId);
    }
    if (!res.ok) this.fail(res, action);
    return mapRelationship(await res.json<RawRelationship>());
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

/** The same profile page (host and path; the case of `@User` doesn't matter). */
function sameUrl(a: string, b: string): boolean {
  const norm = (u: string): string => u.replace(/\/+$/, "").toLowerCase();
  return a !== "" && norm(a) === norm(b);
}

/** The subset of a Mastodon account JSON the dashboard reads. */
interface RawAccount {
  id: string;
  acct: string;
  display_name: string;
  url: string;
  followers_count: number;
  created_at?: string;
  limited?: boolean;
  note?: string;
  fields?: { value: string }[] | null;
}

interface RawTag {
  name: string;
  /** Numbers as strings. */
  history?: { day: string; uses: string; accounts: string }[];
  following?: boolean;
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
  /** Mastodon 4.0+. */
  language?: string | null;
  /** Mastodon 4.3+. */
  published_at?: string | null;
  author_name?: string | null;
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
  language?: string | null;
  in_reply_to_id?: string | null;
  sensitive?: boolean;
  spoiler_text?: string;
}

/** `instance` completes the address of its own accounts, which it sends without a domain. */
function mapAccount(a: RawAccount, instance: string): Account {
  const sites = linkedSites([a.note ?? "", ...(a.fields ?? []).map((f) => f.value)].join(" "));
  return {
    id: a.id,
    acct: acctKey(a.acct, instance),
    displayName: a.display_name,
    url: a.url,
    followersCount: a.followers_count,
    ...(a.created_at ? { createdAt: a.created_at } : {}),
    ...(a.limited ? { limited: true } : {}),
    ...(sites.length > 0 ? { sites } : {}),
  };
}

/** The hosts a profile's text links to; mentions and hashtags aside. */
function linkedSites(html: string): string[] {
  const { maxProfileSites } = getConfig().mastodon;
  const links = [...html.matchAll(/<a\b[^>]*\bhref="https?:\/\/([^"/?#]+)[^>]*>/gi)].filter(([tag]) => !/\b(?:mention|hashtag)\b/.test(tag));
  return [...new Set(links.map((m) => m[1]!.toLowerCase().replace(/^www\./, "")))].slice(0, maxProfileSites);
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
    language: c.language ?? null,
    publishedAt: c.published_at ?? null,
    authorName: c.author_name ?? "",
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

function mapStatus(s: RawStatus, instance: string): MastodonStatus {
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
    reblog: s.reblog ? mapStatus(s.reblog, instance) : null,
    mediaAttachments: (s.media_attachments ?? []).map(mapMedia),
    account: mapAccount(s.account, instance),
    language: s.language ?? null,
    isReply: Boolean(s.in_reply_to_id),
    sensitive: s.sensitive ?? false,
    spoilerText: s.spoiler_text ?? "",
  };
}
