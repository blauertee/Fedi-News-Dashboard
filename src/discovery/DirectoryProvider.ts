import type { NetFacade } from "../platform/net/NetFacade.js";
import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import { HttpError } from "../platform/net/NetErrors.js";
import { getConfig, type PublisherInstance } from "../config/Config.js";
import { mapProfile, type FediProfile, type RawFullAccount } from "../mastodon/accounts.js";
import { qualifyAcct } from "../mastodon/acct.js";
import { textFromHtml } from "../util/url.js";
import { TtlCache } from "./TtlCache.js";
import type { CandidateProvider, OutletCandidate } from "./types.js";
import { createLogger } from "../util/log.js";

const log = createLogger("directory");

/** CACHE revision of a server's directory listing (`FediProfile[]`). */
const DIRECTORY_REV = 1;

/**
 * Candidates from **servers run by publishers themselves** (ARD's
 * `ard.social`, ZDF's `zdf.social`, heise's `social.heise.de`, …): every local
 * account there is the publisher's own, so the server's public profile
 * directory (`GET /api/v1/directory?local=true`) is a list of official
 * accounts — including ones Wikidata doesn't carry yet (the tagesschau account
 * sits on a Wikidata item with no language or country, so the main query
 * can't place it). Which servers count is configuration
 * (`discovery.publisherInstances`), not a ranking: a fact about who operates
 * them.
 *
 * A directory already holds each account's followers, last post and flags, so
 * these candidates need no profile lookup. One unauthenticated request per
 * server, cached for `discovery.directory.cacheTtlMs`.
 */
export class DirectoryProvider implements CandidateProvider {
  readonly id = "publisher" as const;

  constructor(
    private readonly net: NetFacade,
    private readonly storage: StorageFacade,
  ) {}

  async candidates(language: string): Promise<OutletCandidate[]> {
    const servers = getConfig().discovery.publisherInstances.filter((p) => p.languages.includes(language));
    const lists = await Promise.allSettled(servers.map((server) => this.directory(server)));
    const out: OutletCandidate[] = [];
    lists.forEach((result, i) => {
      const server = servers[i]!;
      if (result.status === "rejected") {
        log.warn("publisher directory unavailable", { host: server.host, err: String(result.reason) });
        return;
      }
      for (const profile of result.value) out.push(toCandidate(profile, server, language));
    });
    // Every server failing is a failure of this source; some failing is not.
    if (servers.length > 0 && out.length === 0 && lists.every((r) => r.status === "rejected")) {
      throw (lists[0] as PromiseRejectedResult).reason;
    }
    return out;
  }

  private async directory(server: PublisherInstance): Promise<FediProfile[]> {
    const cfg = getConfig().discovery.directory;
    const cache = new TtlCache<FediProfile[]>(this.storage, `discover:directory:${server.host}`, DIRECTORY_REV);
    const cached = await cache.get(cfg.cacheTtlMs);
    if (cached) return cached;
    const params = new URLSearchParams({ local: "true", order: "active", limit: String(cfg.pageLimit) });
    const res = await this.net.scrape({
      url: `https://${server.host}/api/v1/directory?${params.toString()}`,
      responseType: "json",
      timeoutMs: cfg.timeoutMs,
    });
    if (!res.ok) throw new HttpError(`directory of ${server.host}: HTTP ${res.status}`, res.status);
    const profiles = (await res.json<RawFullAccount[]>())
      .map(mapProfile)
      .filter((p) => !p.suspended)
      .map((p) => ({ ...p, acct: qualifyAcct(p.acct, server.host), movedTo: p.movedTo && qualifyAcct(p.movedTo, server.host) }));
    await cache.set(profiles);
    return profiles;
  }
}

function toCandidate(profile: FediProfile, server: PublisherInstance, language: string): OutletCandidate {
  return {
    acct: profile.acct,
    name: profile.displayName,
    description: textFromHtml(profile.note),
    language,
    countries: [...server.countries],
    category: server.category,
    website: null,
    logo: null,
    sitelinks: 0,
    wikidataId: null,
    sources: ["publisher"],
    profile,
  };
}
