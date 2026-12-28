/**
 * Account and relationship shapes for following (Discover). Kept apart from
 * `MastodonApi.ts`, whose `Account` is the slim author slice a status carries:
 * these are full account JSONs — from the user's own server (search, lookup,
 * following) or, unauthenticated, from an account's home server (the public
 * profile lookup) — so the mapper is shared by both callers.
 *
 * Non-Mastodon servers (GoToSocial, Pleroma/Akkoma, Misskey forks) answer with
 * the same entity but leave some fields out; every optional one has a neutral
 * default here, so a missing `last_status_at` reads as "unknown", never "dead".
 */

import { getConfig } from "../config/Config.js";
import { stripBidiControls, stripEmptyBrackets } from "../util/url.js";

/** A fediverse account as Discover shows and follows it. */
export interface FediProfile {
  /** Id on the server that answered (only meaningful there). */
  id: string;
  /** `user` or `user@domain`, relative to the server that answered. */
  acct: string;
  username: string;
  /** Display name with custom-emoji shortcodes (`:blobcat:`) removed. */
  displayName: string;
  /** The bio, as HTML (render as text only); cut to `discovery.profiles.noteMaxChars`. */
  note: string;
  /** Profile page URL on the home server. */
  url: string;
  /** Static avatar URL, or "" when none. */
  avatar: string;
  followersCount: number;
  statusesCount: number;
  /** Day of the latest post (`YYYY-MM-DD`); null = it has none; absent = the server doesn't say. */
  lastStatusAt?: string | null;
  /** When the account was created (ISO date), or null if the server doesn't say. */
  createdAt: string | null;
  bot: boolean;
  /** Follow requests need approval (a follow ends up "requested"). */
  locked: boolean;
  /** Suspended by its server — not followable. */
  suspended: boolean;
  /** The account it moved to (`acct` relative to the answering server), or null. */
  movedTo: string | null;
  /** Profile links the home server verified (rel="me" both ways), as URLs. */
  verifiedLinks: string[];
}

/** The user's relationship to one account (`/api/v1/accounts/relationships`). */
export interface Relationship {
  id: string;
  following: boolean;
  /** A follow request is pending (locked account). */
  requested: boolean;
}

/** The subset of a Mastodon account JSON read here (everything optional but id/acct). */
export interface RawFullAccount {
  id: string;
  acct: string;
  username?: string;
  display_name?: string;
  note?: string;
  url?: string;
  avatar_static?: string;
  avatar?: string;
  followers_count?: number;
  statuses_count?: number;
  last_status_at?: string | null;
  created_at?: string;
  bot?: boolean;
  locked?: boolean;
  suspended?: boolean;
  moved?: RawFullAccount | null;
  fields?: { name?: string; value?: string; verified_at?: string | null }[];
}

export interface RawRelationship {
  id: string;
  following?: boolean;
  requested?: boolean;
}

export function mapProfile(a: RawFullAccount): FediProfile {
  const { nameMaxChars, noteMaxChars } = getConfig().discovery.profiles;
  const name = stripEmptyBrackets(stripBidiControls(stripShortcodes(a.display_name ?? "")));
  return {
    id: String(a.id),
    acct: a.acct,
    username: a.username ?? a.acct.split("@")[0] ?? a.acct,
    displayName: name.slice(0, nameMaxChars) || (a.username ?? a.acct),
    note: (a.note ?? "").slice(0, noteMaxChars),
    url: a.url ?? "",
    avatar: a.avatar_static || a.avatar || "",
    followersCount: num(a.followers_count),
    statusesCount: num(a.statuses_count),
    ...(a.last_status_at === undefined ? {} : { lastStatusAt: a.last_status_at }),
    createdAt: a.created_at ?? null,
    bot: a.bot === true,
    locked: a.locked === true,
    suspended: a.suspended === true,
    movedTo: a.moved?.acct ?? null,
    verifiedLinks: (a.fields ?? [])
      .filter((f) => !!f.verified_at)
      .map((f) => hrefOf(f.value ?? ""))
      .filter((u): u is string => u !== null),
  };
}

export function mapRelationship(r: RawRelationship): Relationship {
  return { id: String(r.id), following: r.following === true, requested: r.requested === true };
}

/**
 * The `max_id` of the `rel="next"` page in a Mastodon `Link` header, or null
 * when there is no next page.
 */
export function nextMaxId(link: string | undefined): string | null {
  if (!link) return null;
  for (const part of link.split(",")) {
    if (!/rel="?next"?/.test(part)) continue;
    const url = /<([^>]+)>/.exec(part)?.[1];
    if (!url) continue;
    try {
      return new URL(url).searchParams.get("max_id");
    } catch {
      return null;
    }
  }
  return null;
}

function num(n: unknown): number {
  return typeof n === "number" && Number.isFinite(n) ? n : 0;
}

function stripShortcodes(name: string): string {
  return name.replace(/:[A-Za-z0-9_+-]+:/g, "").replace(/\s+/g, " ").trim();
}

/** The link target of a profile field's HTML value (or the value itself if it is a URL). */
function hrefOf(html: string): string | null {
  const href = /href="([^"]+)"/i.exec(html)?.[1];
  const candidate = href ?? html.replace(/<[^>]*>/g, "").trim();
  return /^https?:\/\//i.test(candidate) ? candidate : null;
}
