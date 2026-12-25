import type { FediProfile } from "../mastodon/accounts.js";
import { acctKey } from "../mastodon/acct.js";
import { domainOf } from "../util/url.js";
import { getConfig } from "../config/Config.js";
import type { ProfileLookup } from "./ProfileLookup.js";
import type {
  ActivityState,
  CandidateProvider,
  CandidateSource,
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
 * dropped; moved ones and ones with no post for `discovery.inactiveAfterDays`
 * are flagged (the panel leaves them out of "Follow all"). Nothing here
 * touches the user's own server — following is `FollowService`'s job.
 *
 * Ordering is the panel's (followers, then notability); providers hand in
 * candidates in no meaningful order and nothing here ranks outlets.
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
    const pending = new Map<number, Promise<{ i: number; outlet: DiscoveredOutlet | null }>>();
    candidates.forEach((c, i) => {
      pending.set(
        i,
        (c.profile ? Promise.resolve(c.profile) : this.profiles.lookup(c.acct).catch(() => null)).then(
          (profile) => ({ i, outlet: this.toOutlet(c, profile) }),
        ),
      );
    });
    try {
      while (pending.size > 0) {
        const { i, outlet } = await Promise.race(pending.values());
        pending.delete(i);
        checked++;
        const profileUrl = outlet?.profile?.url.toLowerCase();
        if (!outlet || (profileUrl && seenProfiles.has(profileUrl))) {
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
  private toOutlet(c: OutletCandidate, profile: FediProfile | null): DiscoveredOutlet | null {
    if (profile?.suspended) return null;
    return {
      ...c,
      profile,
      activity: activityOf(profile, this.now()),
      movedTo: profile?.movedTo ?? null,
      verified: isVerified(profile, c.website),
    };
  }
}

/**
 * Merge provider lists into one candidate per address: the first provider's
 * description wins, the best notability and every source are kept, a known
 * profile (from a directory) is carried over.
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
  if (!profile.lastStatusAt) return profile.statusesCount === 0 ? "inactive" : "unknown";
  const last = Date.parse(profile.lastStatusAt);
  if (!Number.isFinite(last)) return "unknown";
  return now - last > getConfig().discovery.inactiveAfterDays * DAY_MS ? "inactive" : "active";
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
