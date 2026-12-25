import type { MastodonApi, MastodonList } from "../mastodon/MastodonApi.js";
import type { Relationship } from "../mastodon/accounts.js";
import { acctKey } from "../mastodon/acct.js";
import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import { AppError } from "../platform/net/NetErrors.js";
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
  /** It was also added to the list (false: no list, or the follow is still a request). */
  addedToList: boolean;
}

/** Whom the user follows, as far as it was read. */
export interface FollowingSnapshot {
  /** `acctKey`s of followed accounts. */
  keys: Set<string>;
  /** Every page was read (otherwise accounts not in `keys` are "unknown"). */
  complete: boolean;
}

/**
 * Following, on the user's own server: resolve an address to the server's
 * account id (`/api/v2/search?resolve=true`, cached), follow / unfollow, and —
 * when the wall reads a list — add the account to that list **after** the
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
    let maxId: string | undefined;
    for (let page = 0; page < maxPages; page++) {
      const { accounts, next } = await this.api.following(me, { limit: pageLimit, ...(maxId ? { maxId } : {}) });
      for (const a of accounts) {
        const key = acctKey(a.acct, this.instance);
        keys.add(key);
        await this.resolved.set(key, a.id);
      }
      if (!next || accounts.length === 0) {
        await this.resolved.flush(getConfig().discovery.profiles.maxEntries);
        return { keys, complete: true };
      }
      maxId = next;
    }
    await this.resolved.flush(getConfig().discovery.profiles.maxEntries);
    return { keys, complete: false };
  }

  /** The account's id on the user's server; throws `notFound` if it can't be found. */
  async resolve(acct: string): Promise<string> {
    const key = acctKey(acct, this.instance);
    const ttl = getConfig().discovery.resolveCacheTtlMs;
    const cached = await this.resolved.get(key, ttl, 0);
    if (cached) return cached;
    const account = await this.api.resolveAccount(acct);
    if (!account) throw new AppError(`account ${acct} not found from ${this.instance}`, "notFound");
    await this.resolved.set(key, account.id);
    await this.resolved.flush(getConfig().discovery.profiles.maxEntries);
    return account.id;
  }

  /**
   * Follow `acct`, then (if `listId` is given and the follow took effect, not
   * just requested) add it to that list. A list failure doesn't undo the
   * follow; it is reported by `addedToList: false`.
   */
  async follow(acct: string, listId?: string): Promise<FollowResult> {
    const id = await this.resolve(acct);
    const relationship = await this.api.follow(id);
    let addedToList = false;
    if (listId && relationship.following) {
      try {
        await this.api.addToList(listId, [id]);
        addedToList = true;
      } catch (err) {
        log.warn("followed, but adding to the list failed", { acct, listId, err: String(err) });
      }
    }
    log.info("followed", { acct, following: relationship.following, requested: relationship.requested, addedToList });
    return { id, relationship, addedToList };
  }

  async unfollow(acct: string): Promise<Relationship> {
    const id = await this.resolve(acct);
    return this.api.unfollow(id);
  }

  /**
   * The list Discover files new sources into when the user asked for their
   * own list: the one created earlier (if it still exists), else a new one
   * titled `title`.
   */
  async ensureOwnList(title: string, existing: MastodonList[]): Promise<MastodonList> {
    const key = `discover:list:${this.instance}`;
    const id = await this.storage.get<string>("CACHE", key, OWN_LIST_REV);
    const found = id ? existing.find((l) => l.id === id) : undefined;
    if (found) return found;
    const list = await this.api.createList(title);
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
