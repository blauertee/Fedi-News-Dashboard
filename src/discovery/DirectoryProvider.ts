import type { NetFacade } from "../platform/net/NetFacade.js";
import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import { HttpError } from "../platform/net/NetErrors.js";
import { fetchRemote, remoteJson } from "./remoteJson.js";
import { getConfig, type PublisherInstance } from "../config/Config.js";
import { mapProfile, type FediProfile, type RawFullAccount } from "../mastodon/accounts.js";
import { acctKey, qualifyAcct } from "../mastodon/acct.js";
import { textFromHtml } from "../util/url.js";
import { TtlCache } from "./TtlCache.js";
import type { KnownKinds } from "./WikidataClient.js";
import type { AccountKind, CandidateProvider, OutletCandidate } from "./types.js";
import { createLogger } from "../util/log.js";

const log = createLogger("directory");

/** CACHE revision of a server's directory listing (`FediProfile[]`). */
const DIRECTORY_REV = 2;

/**
 * Candidates from **servers run by publishers themselves** (ARD's
 * `ard.social`, ZDF's `zdf.social`, heise's `social.heise.de`, …): every local
 * account there is the publisher's or one of its staff's, so the server's public profile
 * directory (`GET /api/v1/directory?local=true`) is a list of official
 * accounts — including ones Wikidata doesn't carry yet (the tagesschau account
 * sits on a Wikidata item with no language or country, so the main query
 * can't place it). Which servers count is configuration
 * (`discovery.publisherInstances`), not a ranking: a fact about who operates
 * them.
 *
 * Mastodon has no field that tells an editorial desk's account from an editor's
 * own. On a server with both (`staffAccounts`), an account is an outlet only if
 * Wikidata carries it on something other than a person, or it is marked as
 * automated; Wikidata's people are `person`, the rest `unclear`.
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
    /** Whose accounts a server hosts, as far as Wikidata knows (`WikidataClient.accountKinds`). */
    private readonly accountKinds: (hosts: string[]) => Promise<KnownKinds> = async () => ({}),
  ) {}

  async candidates(language: string): Promise<OutletCandidate[]> {
    const servers = getConfig().discovery.publisherInstances.filter((p) => p.languages.includes(language));
    const [kinds, lists] = await Promise.all([
      this.accountKinds(servers.filter((s) => s.staffAccounts).map((s) => s.host)).catch((err): KnownKinds => {
        log.warn("couldn't ask whose accounts these are", err);
        return {};
      }),
      Promise.allSettled(servers.map((server) => this.directory(server))),
    ]);
    const out: OutletCandidate[] = [];
    lists.forEach((result, i) => {
      const server = servers[i]!;
      if (result.status === "rejected") {
        log.warn("publisher directory unavailable", { host: server.host, err: String(result.reason) });
        return;
      }
      for (const profile of result.value) {
        out.push(toCandidate(profile, server, language, kindOf(profile, server, kinds)));
      }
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
    const res = await fetchRemote(this.net, {
      url: `https://${server.host}/api/v1/directory?${params.toString()}`,
      responseType: "json",
      timeoutMs: cfg.timeoutMs,
      maxBytes: cfg.maxBytes,
    });
    if (!res.ok) throw new HttpError(`directory of ${server.host}: HTTP ${res.status}`, res.status);
    const profiles = (await remoteJson<RawFullAccount[]>(res))
      .map(mapProfile)
      .filter((p) => !p.suspended)
      .map((p) => ({ ...p, acct: qualifyAcct(p.acct, server.host), movedTo: p.movedTo && qualifyAcct(p.movedTo, server.host) }));
    await cache.set(profiles);
    return profiles;
  }
}

function kindOf(profile: FediProfile, server: PublisherInstance, kinds: KnownKinds): AccountKind {
  const known = kinds[acctKey(profile.acct)];
  if (known) return known;
  return !server.staffAccounts || profile.bot ? "outlet" : "unclear";
}

function toCandidate(
  profile: FediProfile,
  server: PublisherInstance,
  language: string,
  kind: AccountKind,
): OutletCandidate {
  return {
    acct: profile.acct,
    name: profile.displayName,
    description: textFromHtml(profile.note),
    language,
    countries: [...server.countries],
    category: server.category,
    kind,
    satire: false,
    website: null,
    logo: null,
    sitelinks: 0,
    wikidataId: null,
    sources: ["publisher"],
    profile,
  };
}
