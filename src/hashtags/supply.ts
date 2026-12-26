import type { MastodonStatus } from "../domain/models.js";
import type { TagInfo } from "../mastodon/MastodonApi.js";
import type { HashtagGateKnobs, HashtagSupplyKnobs } from "../config/hashtagConfig.js";
import { matchesOutlet } from "../pipeline/outletIdentity.js";
import { isCarrier, noNewsKind } from "../sources/sourceKind.js";
import { canonicalUrl, domainOf } from "../util/url.js";

/**
 * What following a tag would let in, and which single posts may pass
 * (docs/HASHTAG-FOLLOW.md §2 and §3). Pure. The same rule, `strangerProblem`,
 * judges a sample before a tag is followed and every post afterwards, so the
 * forecast is about exactly what the gate will do.
 */

/** Why a stranger's post stays out. */
export type StrangerProblem =
  | "reply"
  | "sensitive"
  | "noStory"
  | "unknownOutlet"
  | "language"
  | "tagSpam"
  | "newAccount";

export interface StrangerRules {
  now: number;
  /** Primary language subtags the user reads. */
  languages: ReadonlySet<string>;
  /** Ids (domains) of the outlets a story may come from (`app/loadStoryGate.recognisedOutlets`). */
  outlets: ReadonlySet<string>;
  knobs: HashtagGateKnobs;
}

/**
 * Whether a post by an account the user doesn't follow may bring a story in,
 * null = yes. Only a link to a recognised outlet counts: then everything the
 * user sees — headline, picture, text — is the newsroom's, and the stranger
 * merely pointed at it.
 */
export function strangerProblem(s: MastodonStatus, rules: StrangerRules): StrangerProblem | null {
  const { knobs } = rules;
  if (s.isReply) return "reply";
  if (s.sensitive || s.spoilerText || s.account.limited) return "sensitive";
  if (!s.card || s.card.type === "photo") return "noStory";
  // By the website alone: an account that shares news isn't a newsroom.
  const outlet = { domain: domainOf(s.card.url).toLowerCase(), accounts: [] };
  if (noNewsKind(s.card.url) !== null || isCarrier(outlet.domain) || !matchesOutlet(outlet, rules.outlets)) return "unknownOutlet";
  if (s.language && !rules.languages.has(s.language.split("-")[0]!.toLowerCase())) return "language";
  if (s.hashtags.length > knobs.maxHashtags) return "tagSpam";
  const created = Date.parse(s.account.createdAt ?? "");
  if (Number.isFinite(created) && rules.now - created < knobs.minAccountAgeMs) return "newAccount";
  return null;
}

export type SupplyReason =
  | "flood"
  | "tooMany"
  | "tooFew"
  | "burst"
  | "irregular"
  | "fewAccounts"
  | "singleSource"
  | "otherLanguage";

export interface Supply {
  /** Posts per day with the tag that the server sees. */
  rawPerDay: number;
  /** Expected stories per day that would pass the gate and are new to the user. */
  storiesPerDay: number;
  /** Complete days with any post, of `observedDays`. */
  activeDays: number;
  observedDays: number;
  /** The busiest day's share of all posts. */
  burst: number;
  accountsPerDay: number;
  /** Share of the sample in one of the user's languages. */
  languageShare: number;
  sampled: number;
  qualified: number;
  /** The most productive account's share of the qualifying posts. */
  topAccountShare: number;
  reasons: SupplyReason[];
}

/**
 * Judge a tag by the server's own seven-day history and its latest posts.
 *
 * `storiesPerDay` is posts per day × the share of the sample that qualifies. With
 * 40 posts that share is uncertain, so it is a Beta estimate starting from the
 * share seen across real tags (`priorQualified` / `priorPosts`): one lucky link
 * doesn't make a tag rich, none doesn't make it certain to be barren.
 *
 * `expected` waives the test for a single burst: somebody who asked for a topic
 * by hand may have a one-week event.
 */
export function assessSupply(
  info: TagInfo,
  sample: readonly MastodonStatus[],
  rules: StrangerRules & { known: ReadonlySet<string> },
  knobs: HashtagSupplyKnobs,
  expected = false,
): Supply {
  // The first entry is today, still running.
  const days = info.history.slice(1);
  const uses = days.map((d) => d.uses);
  const total = uses.reduce((a, b) => a + b, 0);
  const rawPerDay = days.length === 0 ? 0 : total / days.length;
  const accountsPerDay = days.length === 0 ? 0 : days.reduce((a, d) => a + d.accounts, 0) / days.length;
  const activeDays = uses.filter((u) => u > 0).length;
  const burst = total === 0 ? 1 : Math.max(...uses) / total;

  const good = sample.filter((s) => strangerProblem(s, rules) === null);
  const fresh = new Set(good.map((s) => canonicalUrl(s.card!.url)).filter((url) => !rules.known.has(url)));
  const byAccount = new Map<string, number>();
  for (const s of good) byAccount.set(s.account.acct, (byAccount.get(s.account.acct) ?? 0) + 1);
  const topAccountShare = good.length === 0 ? 0 : Math.max(...byAccount.values()) / good.length;
  const spoken = sample.filter((s) => s.language);
  const mine = spoken.filter((s) => rules.languages.has(s.language!.split("-")[0]!.toLowerCase()));
  const languageShare = spoken.length === 0 ? 1 : mine.length / spoken.length;
  const storiesPerDay = (rawPerDay * (fresh.size + knobs.priorQualified)) / (sample.length + knobs.priorPosts);

  const reasons: SupplyReason[] = [];
  const add = (when: boolean, reason: SupplyReason): void => {
    if (when) reasons.push(reason);
  };
  add(rawPerDay > knobs.maxRawPerDay, "flood");
  add(storiesPerDay > knobs.maxStoriesPerDay, "tooMany");
  add(storiesPerDay < knobs.minStoriesPerDay || good.length === 0, "tooFew");
  add(!expected && burst > knobs.maxBurst, "burst");
  add(!expected && activeDays < knobs.minActiveDays, "irregular");
  add(accountsPerDay < knobs.minAccountsPerDay, "fewAccounts");
  add(good.length >= knobs.minForSourceTest && topAccountShare > knobs.maxAccountShare, "singleSource");
  add(languageShare < knobs.minLanguageShare, "otherLanguage");
  return {
    rawPerDay,
    storiesPerDay,
    activeDays,
    observedDays: days.length,
    burst,
    accountsPerDay,
    languageShare,
    sampled: sample.length,
    qualified: good.length,
    topAccountShare,
    reasons,
  };
}
