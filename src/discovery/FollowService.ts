import type { MastodonApi, MastodonList } from "../mastodon/MastodonApi.js";
import type { Relationship } from "../mastodon/accounts.js";
import { acctKey } from "../mastodon/acct.js";
import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import { AppError, isGone, toAppError } from "../platform/net/NetErrors.js";
import { getConfig } from "../config/Config.js";
import { TtlMap } from "./TtlCache.js";
import { createLogger } from "../util/log.js";

const log = createLogger("follow");

/** CACHE revision of the address -> local account id map (`Record<acctKey, {at, value: string|null}>`). */
const RESOLVED_REV = 1;
/** CACHE revision of the id of the list Discover created (`string`). */
const OWN_LIST_REV = 1;

/** What following one account did. */
export interface FollowResult {
  /** The account's id on the user's server. */
  id: string;
  relationship: Relationship;
  /** The list step: `failed` = followed, but not in the list; `none` = no list, or only requested. */
  list: "none" | "added" | "failed";
}

/** The account to follow: its address, and its profile page as the panel's row knows it. */
export interface FollowTarget {
  acct: string;
  profileUrl?: string;
}

/** Whom the user follows, as far as it was read. */
export interface FollowingSnapshot {
  /** `acctKey`s of followed accounts. */
  keys: Set<string>;
  /** Their profile pages, lower-cased (the user's server may use an account's other address). */
  urls: Set<string>;
  /** Every page was read (otherwise accounts not in `keys` are "unknown"). */
  complete: boolean;
}

/**
 * Following, on the user's own server: resolve an address to the server's
 * account id (`/api/v2/search?resolve=true`, cached), follow / unfollow, and —
 * when the pool reads a list — add the account to that list **after** the
 * follow (Mastodon only lists accounts you follow; README "Source discovery").
 * Also reads whom the user already follows, so the panel can say so without a
 * request per row.
 *
 * Every call here costs the user's API rate limit; errors are typed
 * (`HttpError` 403 = the token lacks the follow scope, `RateLimitedError` =
 * pause) and passed up for the panel to explain.
 */
export class FollowService {
  private readonly resolved: TtlMap<string>;
  private me: string | null = null;
  private ownList: Promise<MastodonList> | null = null;

  constructor(
    private readonly api: MastodonApi,
    private readonly storage: StorageFacade,
    private readonly instance: string,
  ) {
    this.resolved = new TtlMap<string>(storage, `discover:resolved:${instance}`, RESOLVED_REV);
  }

  /** Read whom the user follows, up to `discovery.following.maxPages` pages. */
  async following(): Promise<FollowingSnapshot> {
    const { pageLimit, maxPages } = getConfig().discovery.following;
    const me = await this.myId();
    const keys = new Set<string>();
    const urls = new Set<string>();
    let maxId: string | undefined;
    for (let page = 0; page < maxPages; page++) {
      const { accounts, next } = await this.api.following(me, { limit: pageLimit, ...(maxId ? { maxId } : {}) });
      for (const a of accounts) {
        const key = acctKey(a.acct, this.instance);
        keys.add(key);
        if (a.url) urls.add(a.url.toLowerCase());
        await this.resolved.set(key, a.id);
      }
      if (!next || accounts.length === 0) {
        await this.resolved.flush(getConfig().discovery.profiles.maxEntries);
        return { keys, urls, complete: true };
      }
      maxId = next;
    }
    await this.resolved.flush(getConfig().discovery.profiles.maxEntries);
    return { keys, urls, complete: false };
  }

  /** The account's id on the user's server; throws `notFound` if it can't be found. */
  async resolve({ acct, profileUrl }: FollowTarget): Promise<string> {
    const key = acctKey(acct, this.instance);
    const ttl = getConfig().discovery.resolveCacheTtlMs;
    const cached = await this.resolved.get(key, ttl, 0);
    if (cached) return cached;
    const account = await this.api.resolveAccount(acct, profileUrl);
    if (!account) throw new AppError(`account ${acct} not found from ${this.instance}`, "notFound");
    await this.resolved.set(key, account.id);
    await this.resolved.flush(getConfig().discovery.profiles.maxEntries);
    return account.id;
  }

  /**
   * Follow the account, then (if `listId` is given and the follow took effect,
   * not just requested) add it to that list. A list failure doesn't undo the
   * follow; it is reported by `list: "failed"`.
   */
  async follow(target: FollowTarget, listId?: string): Promise<FollowResult> {
    const { acct } = target;
    const { id, relationship } = await this.change(target, "follow");
    let list: FollowResult["list"] = "none";
    if (listId && relationship.following) {
      try {
        await this.api.addToList(listId, [id]);
        list = "added";
      } catch (err) {
        list = "failed";
        log.warn("followed, but adding to the list failed", { acct, listId, err: String(err) });
      }
    }
    log.info("followed", { acct, following: relationship.following, requested: relationship.requested, list });
    return { id, relationship, list };
  }

  async unfollow(target: FollowTarget): Promise<Relationship> {
    return (await this.change(target, "unfollow")).relationship;
  }

  /**
   * Send one follow / unfollow. A remembered id the server no longer knows is
   * looked up afresh, once. When the answer got lost (timeout, dropped
   * connection) the server may have done it all the same, so it is asked where
   * things stand instead of guessing.
   */
  private async change(
    target: FollowTarget,
    action: "follow" | "unfollow",
  ): Promise<{ id: string; relationship: Relationship }> {
    const id = await this.resolve(target);
    try {
      return { id, relationship: await this.api[action](id) };
    } catch (err) {
      if (isGone(err)) {
        await this.resolved.remove(acctKey(target.acct, this.instance));
        const fresh = await this.resolve(target);
        if (fresh === id) throw err;
        return { id: fresh, relationship: await this.api[action](fresh) };
      }
      const { kind } = toAppError(err);
      if (kind !== "timeout" && kind !== "network") throw err;
      const [now] = await this.api.relationships([id]).catch(() => []);
      const done = now && (action === "follow" ? now.following || now.requested : !now.following && !now.requested);
      if (!done) throw err;
      log.info("the answer got lost, but it was done", { acct: target.acct, action });
      return { id, relationship: now };
    }
  }

  /**
   * The list Discover files new sources into when the user asked for their
   * own list: the one created earlier, else one of that title (signing out
   * forgets the first), else a new one. Follows clicked in quick succession
   * share one call, so they can't create it twice.
   */
  ensureOwnList(title: string): Promise<MastodonList> {
    this.ownList ??= this.findOrCreateList(title).catch((err) => {
      this.ownList = null;
      throw err;
    });
    return this.ownList;
  }

  private async findOrCreateList(title: string): Promise<MastodonList> {
    const key = `discover:list:${this.instance}`;
    const existing = await this.lists();
    const id = await this.storage.get<string>("CACHE", key, OWN_LIST_REV);
    const found = existing.find((l) => l.id === id) ?? existing.find((l) => l.title === title);
    const list = found ?? (await this.api.createList(title));
    await this.storage.set("CACHE", key, list.id, OWN_LIST_REV);
    return list;
  }

  /** The user's lists (for the list-mode note and the own-list option). */
  lists(): Promise<MastodonList[]> {
    return this.api.lists();
  }

  private async myId(): Promise<string> {
    this.me ??= (await this.api.verifyCredentials()).id;
    return this.me;
  }
}
