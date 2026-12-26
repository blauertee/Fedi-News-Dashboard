import type { NewsItem, PageClaim } from "../domain/models.js";
import { getConfig } from "../config/Config.js";
import { isCarrier, isHosted, noNewsKind, siteOf } from "./sourceKind.js";

/**
 * Whether a source is a newsroom — for this user, from evidence, never from a list of
 * the app's (docs/ARCHITECTURE.md, "Whose stories"). Pure.
 *
 * - `trusted`: chosen by the user, or a site whose pages declare news and that a followed
 *   account speaks for, the catalogue of outlets the user has opened lists, or several
 *   accounts have brought on several days;
 * - `probable`: one of these vouches for it, or the article's own structured data does;
 * - `unknown`: nothing speaks for it — nor against it;
 * - `none`: a platform, a shop, somebody's server: never a newsroom.
 */
export type Standing = "trusted" | "probable" | "unknown" | "none";

const RANK: Record<Standing, number> = { none: 0, unknown: 1, probable: 2, trusted: 3 };

export function atLeast(standing: Standing, least: Standing): boolean {
  return RANK[standing] >= RANK[least];
}

/** What is known about one site (`SourceBook`). */
export interface SiteFacts {
  /** What its pages declared, recent ones counting more. */
  claims: Record<PageClaim, number>;
  /** An account the user follows is the site's own, or links to hardly anything else. */
  hasVoice: boolean;
  /** Followed accounts that brought stories of it lately, the days they did, and how many stories. */
  accounts: number;
  days: number;
  stories: number;
}

export function standingOfSite(facts: SiteFacts | undefined, marks: { chosen: boolean; listed: boolean }): Standing {
  if (marks.chosen) return "trusted";
  if (!facts) return marks.listed ? "probable" : "unknown";
  const k = getConfig().pipeline.sources.standing;
  const { news, article, page } = facts.claims;
  const read = news + article + page;
  // Pages nobody could read speak neither for a site nor against it.
  if (read > 0 && (news + article) / read < k.minArticleShare) return "unknown";
  const vouchedFor = facts.hasVoice || marks.listed;
  const declaresNews = read > 0 && news / read >= k.minArticleShare;
  if (declaresNews && (vouchedFor || (facts.days >= k.trustedDays && facts.accounts >= k.trustedAccounts))) return "trusted";
  if (marks.listed) return "probable";
  // One story is no proof: a newsroom goes on publishing.
  if (facts.stories < k.minStories) return "unknown";
  return facts.hasVoice || declaresNews || facts.accounts >= k.minAccounts ? "probable" : "unknown";
}

/** What decides about a story besides its site. */
export interface SourceLookup {
  site(site: string): Standing;
  /** The site a followed account speaks for, or null. */
  voiceOf(acct: string): string | null;
}

/**
 * The standing behind one story: its site's, or what its own page declares — and for a
 * video, which mostly lies on a platform or the poster's server, that of the account
 * that posted it.
 */
export function standingOfStory(item: Pick<NewsItem, "canonicalUrl" | "outletDomain" | "kind" | "claim" | "sharers">, known: SourceLookup): Standing {
  const best = (a: Standing, b: Standing): Standing => (atLeast(a, b) ? a : b);
  const { outletDomain: domain } = item;
  let standing: Standing = "none";
  if (!isCarrier(domain) && noNewsKind(item.canonicalUrl) === null) {
    standing = known.site(siteOf(domain));
    if (item.claim === "news" && !isHosted(domain)) standing = best(standing, "probable");
  }
  if (item.kind === "video") {
    for (const { acct } of Object.values(item.sharers)) {
      const site = acct ? known.voiceOf(acct) : null;
      if (site) standing = best(standing, known.site(site));
    }
  }
  return standing;
}
