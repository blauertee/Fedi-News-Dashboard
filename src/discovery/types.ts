import type { DiscoverCategory } from "../config/Config.js";
import type { FediProfile } from "../mastodon/accounts.js";

/** Where a candidate came from — named in the panel, never used for ranking. */
export type CandidateSource = "wikidata" | "publisher";

/**
 * Whose account it is, as far as the data says: `outlet` (a medium or one of
 * its desks), `person` (Wikidata: a human — a journalist's own account), or
 * `unclear` (an account on a publisher's server that also hosts its staff, and
 * nothing says which it is). Only outlets are listed among the outlets.
 */
export type AccountKind = "outlet" | "person" | "unclear";

/**
 * A news outlet's fediverse account as a provider describes it, before
 * anything about the account itself is known. One outlet with several
 * accounts (a newsroom and its tech desk) is one candidate per account.
 */
export interface OutletCandidate {
  /** Qualified address, `user@domain`. */
  acct: string;
  /** The outlet's name (Wikidata label in the UI language, or the display name). */
  name: string;
  /** A short description (Wikidata description, or the account's bio as text). */
  description: string;
  /** The outlet language it was found for (a key of `discovery.wikidata.languages`). */
  language: string;
  /** ISO country codes, limited to the language's countries. */
  countries: string[];
  category: DiscoverCategory | null;
  kind: AccountKind;
  /** Wikidata classes it as satire (`discovery.wikidata.satireClasses`). */
  satire: boolean;
  /** Official website, if known. */
  website: string | null;
  /** Logo thumbnail URL (Wikimedia Commons), if known. */
  logo: string | null;
  /**
   * Notability: how many Wikimedia sites have an article on the outlet
   * (Wikidata sitelinks; 0 if not from Wikidata). A tie-breaker only.
   */
  sitelinks: number;
  /** Wikidata item id (`Q…`), if from Wikidata. */
  wikidataId: string | null;
  sources: CandidateSource[];
  /** The account itself, when the provider already knows it (a server directory). */
  profile?: FediProfile;
}

/** Whether an account looks alive, by what its home server reports. */
export type ActivityState = "active" | "inactive" | "moved" | "unknown";

/** A candidate plus what its home server says about the account. */
export interface DiscoveredOutlet extends Omit<OutletCandidate, "profile"> {
  /** The public profile, or null if its server couldn't be asked. */
  profile: FediProfile | null;
  activity: ActivityState;
  /** Where a moved account went (qualified address), else null. */
  movedTo: string | null;
  /** What ties the account to the outlet, or null when nothing does. */
  confirmation: Confirmation | null;
  /**
   * Created less than `discovery.newAccountDays` ago with nothing confirming
   * it — what an impostor's account in a vandalised Wikidata entry looks like.
   */
  suspiciouslyNew: boolean;
}

/**
 * A sign that the account really is the outlet's:
 *  - `ownServer` — it lives on the outlet's own domain (or a server the
 *    publisher runs, `discovery.publisherInstances`); only the domain's owner
 *    can create accounts there;
 *  - `link` — the account's server reports a verified link (rel="me" both ways)
 *    to the outlet's website. True as long as that server is honest: one run by
 *    an impostor could claim it.
 * Neither helps against an edit of the *website* in Wikidata, so `domain` is
 * always shown with it.
 */
export interface Confirmation {
  by: "ownServer" | "link";
  domain: string;
}

/** A source of candidates (Wikidata, publisher-run servers, …). */
export interface CandidateProvider {
  readonly id: CandidateSource;
  /**
   * Candidates for one outlet language. `uiLanguage` picks the labels'
   * language. Throws a typed `AppError` when the source can't be reached.
   */
  candidates(language: string, uiLanguage: string): Promise<OutletCandidate[]>;
}
