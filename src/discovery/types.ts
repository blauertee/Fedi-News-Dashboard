import type { DiscoverCategory } from "../config/Config.js";
import type { FediProfile } from "../mastodon/accounts.js";

/** Where a candidate came from — named in the panel, never used for ranking. */
export type CandidateSource = "wikidata" | "publisher";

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
  /**
   * The account's home server verified a profile link to the outlet's
   * website (Mastodon's rel="me" check) — the outlet confirms the account.
   */
  verified: boolean;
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
