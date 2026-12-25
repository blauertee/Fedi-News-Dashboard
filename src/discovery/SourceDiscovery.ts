import type { FediProfile } from "../mastodon/accounts.js";
import { acctDomain, acctKey } from "../mastodon/acct.js";
import { domainOf } from "../util/url.js";
import { getConfig } from "../config/Config.js";
import type { ProfileLookup } from "./ProfileLookup.js";
import type {
  AccountKind,
  ActivityState,
  CandidateProvider,
  CandidateSource,
  Confirmation,
  DiscoveredOutlet,
  OutletCandidate,
} from "./types.js";
import { createLogger } from "../util/log.js";
import { debug } from "../util/debug.js";

const log = createLogger("discover");

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * What a Discover run reports, in order: how many candidates the providers
 * found (and which providers failed), then one `outlet` per account as its
 * profile arrives (in arrival order — the panel sorts), then `done` (`dropped`
 * counts suspended accounts and second addresses of an account already shown).
 */
export type DiscoveryEvent =
  | { type: "candidates"; count: number; failed: CandidateSource[] }
  | { type: "outlet"; outlet: DiscoveredOutlet }
  | { type: "done"; checked: number; dropped: number };

/**
 * Orchestrates Discover: ask every provider for candidates (in parallel; one
 * failing doesn't sink the others), merge them by address, then look each
 * account up on its own server and stream the results. Suspended accounts are
 * dropped, as are moved ones whose new address is listed itself; other moved
 * ones, ones with no post for `discovery.inactiveAfterDays` and suspiciously
 * new ones are flagged (the panel leaves them out of "Follow all"). Nothing
 * here touches the user's own server — following is `FollowService`'s job.
 *
 * At most `discovery.profiles.concurrency` lookups run at once, and new ones
 * start only while somebody reads the stream: ending the loop ends the traffic.
 *
 * Ordering is the panel's (satire last, then followers, then notability);
 * nothing here ranks outlets.
 */
export class SourceDiscovery {
  constructor(
    private readonly providers: CandidateProvider[],
    private readonly profiles: ProfileLookup,
    private readonly now: () => number = Date.now,
  ) {}

  async *discover(language: string, uiLanguage: string): AsyncGenerator<DiscoveryEvent> {
    const results = await Promise.allSettled(this.providers.map((p) => p.candidates(language, uiLanguage)));
    const failed: CandidateSource[] = [];
    const lists: OutletCandidate[][] = [];
    results.forEach((r, i) => {
      if (r.status === "fulfilled") lists.push(r.value);
      else {
        failed.push(this.providers[i]!.id);
        log.warn("candidate provider failed", { provider: this.providers[i]!.id, err: String(r.reason) });
      }
    });
    if (lists.length === 0 && results.length > 0) {
      // Nothing to show at all: let the panel say so (with "Try again").
      throw (results[0] as PromiseRejectedResult).reason;
    }
    const candidates = mergeCandidates(lists);
    yield { type: "candidates", count: candidates.length, failed };
    debug.sample("discover", { stage: "candidates", language, count: candidates.length, failed });

    let checked = 0;
    let dropped = 0;
    // Two addresses can lead to one account (an alias domain whose WebFinger
    // points at the real server): keep the first, by profile URL.
    const seenProfiles = new Set<string>();
    const addresses = new Set(candidates.map((c) => acctKey(c.acct)));
    const sharedNames = duplicates(candidates.map((c) => c.name));
    // Accounts already known (from a directory) first: they show at once.
    const queue = [...candidates.filter((c) => c.profile), ...candidates.filter((c) => !c.profile)];
    const pending = new Map<string, Promise<{ key: string; outlet: DiscoveredOutlet | null }>>();
    const { concurrency } = getConfig().discovery.profiles;
    const startNext = (): void => {
      while (pending.size < concurrency && queue.length > 0) {
        const c = takeNext(queue, [...pending.keys()].map(acctDomain), getConfig().net.scrapePerHost);
        const key = acctKey(c.acct);
        pending.set(
          key,
          (c.profile ? Promise.resolve(c.profile) : this.profiles.lookup(c.acct).catch(() => null)).then(
            (profile) => ({ key, outlet: this.toOutlet(c, profile, sharedNames) }),
          ),
        );
      }
    };
    try {
      for (startNext(); pending.size > 0; startNext()) {
        const { key, outlet } = await Promise.race(pending.values());
        pending.delete(key);
        checked++;
        const profileUrl = outlet?.profile?.url.toLowerCase();
        const movedToListed = !!outlet?.movedTo && addresses.has(acctKey(outlet.movedTo));
        if (!outlet || movedToListed || (profileUrl && seenProfiles.has(profileUrl))) {
          dropped++;
          continue;
        }
        if (profileUrl) seenProfiles.add(profileUrl);
        yield { type: "outlet", outlet };
      }
    } finally {
      await this.profiles.flush();
    }
    log.info("discover run complete", { language, checked, dropped });
    yield { type: "done", checked, dropped };
  }

  /** Classify one candidate by its profile; null drops it (suspended). */
  private toOutlet(
    c: OutletCandidate,
    profile: FediProfile | null,
    sharedNames: Set<string>,
  ): DiscoveredOutlet | null {
    if (profile?.suspended) return null;
    const confirmation = confirmationOf(c, profile);
    return {
      ...c,
      // One outlet, several accounts (c't and c't Fotografie): Wikidata has one
      // name for them all, the accounts' own names tell them apart.
      name: (sharedNames.has(c.name) && profile?.displayName) || c.name,
      profile,
      activity: activityOf(profile, this.now()),
      movedTo: profile?.movedTo ?? null,
      confirmation,
      suspiciouslyNew: !confirmation && isNew(profile, this.now()),
    };
  }
}

/** Take the first candidate whose server isn't busy already, else simply the first. */
function takeNext(queue: OutletCandidate[], busyHosts: string[], perHost: number): OutletCandidate {
  const free = queue.findIndex((c) => {
    const host = acctDomain(c.acct);
    return busyHosts.filter((h) => h === host).length < perHost;
  });
  return queue.splice(Math.max(0, free), 1)[0]!;
}

function duplicates(names: string[]): Set<string> {
  const seen = new Set<string>();
  return new Set(names.filter((n) => seen.size === seen.add(n).size));
}

/** Which kind wins when two sources differ on an account: a person is never listed as an outlet. */
const KIND_ORDER: AccountKind[] = ["person", "outlet", "unclear"];

/**
 * Merge provider lists into one candidate per address: the first provider's
 * description wins, the best notability and every source are kept, a known
 * profile (from a directory) is carried over. A publisher's server knows its
 * own accounts' names best: Wikidata files `swr3@ard.social` under both the
 * radio station and the TV channel.
 */
export function mergeCandidates(lists: OutletCandidate[][]): OutletCandidate[] {
  const byKey = new Map<string, OutletCandidate>();
  for (const list of lists) {
    for (const c of list) {
      const key = acctKey(c.acct);
      const prev = byKey.get(key);
      if (!prev) {
        byKey.set(key, { ...c, sources: [...c.sources], countries: [...c.countries] });
        continue;
      }
      prev.sitelinks = Math.max(prev.sitelinks, c.sitelinks);
      prev.description ||= c.description;
      prev.website ??= c.website;
      prev.logo ??= c.logo;
      prev.wikidataId ??= c.wikidataId;
      prev.category ??= c.category;
      prev.satire ||= c.satire;
      if (KIND_ORDER.indexOf(c.kind) < KIND_ORDER.indexOf(prev.kind)) prev.kind = c.kind;
      if (c.sources.includes("publisher") && c.name) prev.name = c.name;
      if (!prev.profile && c.profile) prev.profile = c.profile;
      for (const s of c.sources) if (!prev.sources.includes(s)) prev.sources.push(s);
      for (const k of c.countries) if (!prev.countries.includes(k)) prev.countries.push(k);
    }
  }
  return [...byKey.values()];
}

/** Moved, inactive (no post for `inactiveAfterDays`), active, or unknown. */
export function activityOf(profile: FediProfile | null, now: number): ActivityState {
  if (!profile) return "unknown";
  if (profile.movedTo) return "moved";
  // Servers that keep the date say null for "none" — or, on Mastodon, none for years.
  if (profile.lastStatusAt === null) return "inactive";
  if (!profile.lastStatusAt) return profile.statusesCount === 0 ? "inactive" : "unknown";
  const last = Date.parse(profile.lastStatusAt);
  if (!Number.isFinite(last)) return "unknown";
  return now - last > getConfig().discovery.inactiveAfterDays * DAY_MS ? "inactive" : "active";
}

/** What ties the account to the outlet (see `Confirmation`), or null. */
export function confirmationOf(c: OutletCandidate, profile: FediProfile | null): Confirmation | null {
  if (!profile || c.kind !== "outlet") return null;
  const home = acctDomain(c.acct);
  if (c.sources.includes("publisher")) return { by: "ownServer", domain: home };
  if (!c.website) return null;
  const site = siteOf(c.website);
  if (home === site || home.endsWith(`.${site}`)) return { by: "ownServer", domain: site };
  return isVerified(profile, c.website) ? { by: "link", domain: site } : null;
}

/** Created less than `discovery.newAccountDays` ago (false if the server doesn't say). */
function isNew(profile: FediProfile | null, now: number): boolean {
  const created = Date.parse(profile?.createdAt ?? "");
  return Number.isFinite(created) && now - created < getConfig().discovery.newAccountDays * DAY_MS;
}

/** Whether a verified profile link points at the outlet's website (same site). */
export function isVerified(profile: FediProfile | null, website: string | null): boolean {
  if (!profile || profile.verifiedLinks.length === 0) return false;
  if (!website) return false;
  const site = siteOf(website);
  return profile.verifiedLinks.some((link) => {
    const d = siteOf(link);
    return d === site || d.endsWith(`.${site}`) || site.endsWith(`.${d}`);
  });
}

function siteOf(url: string): string {
  return domainOf(url).toLowerCase();
}
