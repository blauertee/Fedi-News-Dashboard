import type { NetFacade } from "../platform/net/NetFacade.js";
import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import { getConfig } from "../config/Config.js";
import { mapProfile, type FediProfile, type RawFullAccount } from "../mastodon/accounts.js";
import { acctDomain, acctKey, acctUser, qualifyAcct } from "../mastodon/acct.js";
import { TtlMap } from "./TtlCache.js";
import { createLogger } from "../util/log.js";

const log = createLogger("profiles");

/** CACHE revision of the profile map (`Record<acctKey, {at, value: FediProfile | null}>`). */
const PROFILES_REV = 1;
const PROFILES_KEY = "discover:profiles";

/** Statuses that settle "this account can't be looked up here" (remembered, negative TTL). */
const DEFINITE_MISS = new Set([401, 403, 404, 410]);

/**
 * Reads an account's public profile **from its own server**, unauthenticated
 * (`GET https://<domain>/api/v1/accounts/lookup?acct=<user>`): followers,
 * latest post day, moved/suspended flags, verified profile links. Asking the
 * home server (not the user's) keeps Discover from spending the user's API
 * rate limit (300 requests / 5 min on Mastodon) on a list of hundreds, and
 * its numbers are the authoritative ones.
 *
 * When the address's domain isn't the server (an account `@news@example.com`
 * hosted on `social.example.com`), WebFinger on the domain names the real
 * server, and the lookup is retried there. Servers that refuse anonymous API
 * access (GoToSocial, Mastodon in secure mode) answer 401 — the account is then
 * "unknown", still followable. Results are cached
 * (`discovery.profiles.cacheTtlMs`; definite misses for `negativeCacheTtlMs`;
 * timeouts and 5xx are not remembered). Requests go through the scrape pool
 * (its per-host cap spreads them politely).
 */
export class ProfileLookup {
  private readonly cache: TtlMap<FediProfile>;

  constructor(
    private readonly net: NetFacade,
    storage: StorageFacade,
  ) {
    this.cache = new TtlMap<FediProfile>(storage, PROFILES_KEY, PROFILES_REV);
  }

  /**
   * The profile of `acct` (`user@domain`) with its `acct`/`movedTo` qualified,
   * or null if its server couldn't tell.
   */
  async lookup(acct: string): Promise<FediProfile | null> {
    const cfg = getConfig().discovery.profiles;
    const key = acctKey(acct);
    const cached = await this.cache.get(key, cfg.cacheTtlMs, cfg.negativeCacheTtlMs);
    if (cached !== undefined) return cached;

    const domain = acctDomain(acct);
    const user = acctUser(acct);
    let outcome = await this.ask(domain, user);
    if (outcome.kind === "miss" || outcome.kind === "error") {
      // The address's domain may only delegate to the real server.
      const server = await this.webfingerServer(acct);
      if (server && server.host !== domain) outcome = await this.ask(server.host, server.user);
    }
    if (outcome.kind === "found") {
      const home = outcome.host;
      const profile: FediProfile = {
        ...outcome.profile,
        // Keep the address as published (its domain may be the WebFinger one).
        acct: qualifyAcct(acct, domain),
        movedTo: outcome.profile.movedTo ? qualifyAcct(outcome.profile.movedTo, home) : null,
      };
      await this.cache.set(key, profile);
      return profile;
    }
    if (outcome.kind === "miss") await this.cache.set(key, null);
    return null;
  }

  /** Write the cache back (call once a batch of lookups is done). */
  flush(): Promise<void> {
    return this.cache.flush(getConfig().discovery.profiles.maxEntries);
  }

  private async ask(
    host: string,
    user: string,
  ): Promise<{ kind: "found"; profile: FediProfile; host: string } | { kind: "miss" } | { kind: "error" }> {
    try {
      const res = await this.net.scrape({
        url: `https://${host}/api/v1/accounts/lookup?${new URLSearchParams({ acct: user }).toString()}`,
        responseType: "json",
        timeoutMs: getConfig().discovery.profiles.timeoutMs,
        headers: { Accept: "application/json" },
      });
      if (res.ok) {
        const raw = await res.json<RawFullAccount>();
        if (raw && typeof raw.id !== "undefined" && typeof raw.acct === "string") {
          return { kind: "found", profile: mapProfile(raw), host };
        }
        return { kind: "miss" };
      }
      return DEFINITE_MISS.has(res.status) ? { kind: "miss" } : { kind: "error" };
    } catch (err) {
      log.debug("profile lookup failed", { host, user, err: String(err) });
      return { kind: "error" };
    }
  }

  /** WebFinger: the host and username of the actor behind `acct`, if the domain says. */
  private async webfingerServer(acct: string): Promise<{ host: string; user: string } | null> {
    try {
      const res = await this.net.scrape({
        url: `https://${acctDomain(acct)}/.well-known/webfinger?${new URLSearchParams({ resource: `acct:${acct}` }).toString()}`,
        responseType: "json",
        timeoutMs: getConfig().discovery.profiles.timeoutMs,
        headers: { Accept: "application/jrd+json, application/json" },
      });
      if (!res.ok) return null;
      const jrd = await res.json<{ links?: { rel?: string; type?: string; href?: string }[] }>();
      const self = jrd.links?.find((l) => l.rel === "self" && (l.type ?? "").includes("activity+json"));
      if (!self?.href) return null;
      const url = new URL(self.href);
      const user = /\/(?:users|u|@)\/?([^/]+)\/?$/.exec(url.pathname)?.[1] ?? acctUser(acct);
      return { host: url.hostname.toLowerCase(), user: decodeURIComponent(user) };
    } catch {
      return null;
    }
  }
}
