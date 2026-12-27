import type { NewsItem, SectionId, StoryFlags } from "../domain/models.js";
import type { Breakdown, Remark } from "../domain/terms.js";
import type { TopicScoreFn, TopicTerm } from "../topics/TopicScorer.js";
import type { Arrival, Arrivals } from "./BoostLog.js";
import type { CompositionTrace, Edition, Measure, Omission, Relaxation, TopBar, TopStep, TracedStory } from "../ui/editionLogic.js";
import { NOT_ASKED } from "../ui/editionLogic.js";
import { Ranker, type Baselines } from "../pipeline/stages/Ranker.js";
import { reactionsOf } from "../pipeline/sharers.js";
import { preference, type Preference } from "../pipeline/StoryClusterer.js";
import { outletNames } from "../pipeline/outletName.js";
import { cameOutAt } from "../util/age.js";
import { getConfig } from "../config/Config.js";

/**
 * "Explain the ranking" (docs/SCORING.md §8): what an edition was composed from and by which
 * numbers, noted while it was composed. Only with the switch on (`app/ExplainSwitch`), and only
 * notes: the terms are the lists the ranking's own functions return (`domain/terms`), taken
 * over as they are. So nothing here, nor in the view, knows a rule: what a function lists is
 * noted and shown.
 *
 * Stored as it is (`EditionStore`, CACHE): bump the revision there when its shape changes.
 */
export interface EditionExplanation {
  /** The edition's. */
  id: string;
  composedAt: number;
  outlets: { domain: string; name: string }[];
  /** Stories that took part; ranks count among them. */
  ranked: number;
  /** The same for stories a hashtag brought: they compete only with each other. */
  rankedByTag: number;
  lead: CompositionTrace["lead"];
  measures: CompositionTrace["measures"];
  /** What the conditions for the lead don't ask (`ranking.notAsked`). */
  notAsked: readonly string[];
  relaxed: readonly Relaxation[];
  /** Every article of the pool: the stories in order of importance, then the others. */
  articles: ExplainedArticle[];
  /** Articles left out here because there were too many (`explain.maxArticles`). */
  dropped: number;
}

export interface ExplainedPost extends Arrival {
  /** "" if the page doesn't name it either. */
  acct: string;
  favourites: number;
  reblogs: number;
  /** When these were read (epoch ms). */
  readAt: number;
}

export interface ExplainedArticle {
  url: string;
  title: string;
  /** Index into `outlets`. */
  outlet: number;
  /** When its first post was made (epoch ms); null: unreadable. */
  postedAt: number | null;
  /** When the article came out by its own word (epoch ms), if that was before the post: its age counts from then. */
  publishedAt?: number;
  postUrl?: string;
  /** Where it belongs: for one that stands for its story, where the story does. */
  section?: SectionId;
  /** What put it there, if not its publisher's rubric: its words, what it is about, or the other articles on the event. */
  sectionBy?: NonNullable<NewsItem["filed"]>["by"] | "others";
  /** What it belongs to rather, had the edition such a section (`TracedStory.subject`). */
  subject?: SectionId;
  /** Why it counts as from the user's region, if it does. */
  regional?: NewsItem["regional"];
  flags?: StoryFlags;
  lang?: string;
  viaTag?: string;
  /** The user's server's counts, summed over all posts; `posts` are the most noticed of them. */
  favourites: number;
  reblogs: number;
  posts: ExplainedPost[];
  postCount: number;
  /** As the selection used them. */
  popularity: number;
  score: number;
  /** What the reactions count for; what popularity and score are made of. */
  points: Breakdown;
  popularityBy: Breakdown & { remarks: Remark[] };
  /** Absent when the interests couldn't be read. */
  scoreBy?: Breakdown;
  /** Those with a say in full, the neutral ones by name only. */
  topics?: (TopicTerm | string)[];
  /** Why it has no place of its own. */
  omitted?: { why: Omission; by?: string };
  /** Set on the article that stands for its story. */
  story?: ExplainedStory;
}

export interface ExplainedStory extends Pick<TracedStory, "by" | "checks" | "sectionChecks" | "whatIf"> {
  /** The other articles, and what this one was preferred for. */
  others: string[];
  preferredFor?: Preference;
  /** Places among the stories that took part, from 1; absent for a read one. */
  rank?: Record<Measure, number>;
  /** The block it stands in (`EditionBlock.key`). */
  block?: string;
  /** It is that block's big story. */
  lead?: true;
  /** It waits behind the line at the block's end (`EditionBlock.rest`), as this number of those there, from 1. */
  rest?: number;
  /** How it came into the top block, and as which number — or why not. */
  top?: Omit<TopStep, "url"> & { step: number };
  barred?: TopBar;
  follows?: string;
  carriedFrom?: number;
}

export interface ExplainInput {
  edition: Edition;
  trace: CompositionTrace;
  /** The pool it was composed from, as it was scored then. */
  items: readonly NewsItem[];
  /** What the interests were scored by (`StatsUpdater.rescore`); null: unknown. */
  interest: TopicScoreFn | null;
  baselines: Baselines;
  /** Which outlet's article is preferred (`outletRank`). */
  leadRank: (item: NewsItem) => number;
  /** How the posts came in, as far as that was noted. */
  arrivals?: Arrivals;
}

/** Put down what a composition noted, together with what its numbers rest on. Changes nothing it is given. */
export function explainEdition({ edition, trace, items, interest, baselines, leadRank, arrivals = {} }: ExplainInput): EditionExplanation {
  const { explain, ranking } = getConfig();
  const ranker = new Ranker(ranking);
  const nameOf = outletNames(items);

  const outlets: EditionExplanation["outlets"] = [];
  const outletAt = new Map<string, number>();
  const outletIndex = (domain: string): number => {
    if (!outletAt.has(domain)) outletAt.set(domain, outlets.push({ domain, name: nameOf({ outletDomain: domain }) }) - 1);
    return outletAt.get(domain)!;
  };

  const stories = new Map(trace.stories.map((s) => [s.story.leadUrl, s]));
  const takesPart = (url: string): boolean => !stories.get(url)!.checks.some((c) => c.key === "unread" && !c.ok);
  const byTag = (url: string): boolean => stories.get(url)!.lead.viaTag !== undefined;
  const importance = ranks(trace.order.importance.filter(takesPart), byTag);
  const personal = ranks(trace.order.personal.filter(takesPart), byTag);
  const blocks = new Map(edition.blocks.flatMap((b) => [
    ...[...b.stories, ...b.overflow].map((s) => [s.leadUrl, { key: b.key, story: s, isLead: b.lead === s.leadUrl, rest: 0 as number }] as const),
    ...b.rest.map((s, i) => [s.leadUrl, { key: b.key, story: s, isLead: false, rest: i + 1 }] as const),
  ]));
  const steps = new Map(trace.steps.map(({ url, ...step }, i) => [url, { ...step, step: i + 1 }]));

  const storyOf = (traced: TracedStory): ExplainedStory => {
    const url = traced.story.leadUrl;
    const [first, ...others] = traced.members;
    const next = [...others].sort((a, b) => preference(a, b, leadRank).order)[0];
    const placed = blocks.get(url);
    const [top, barred] = [steps.get(url), trace.barred.get(url)];
    return {
      by: traced.by,
      checks: traced.checks,
      ...(traced.sectionChecks ? { sectionChecks: traced.sectionChecks } : {}),
      whatIf: traced.whatIf,
      others: others.map((m) => m.canonicalUrl),
      ...(next ? { preferredFor: preference(first!, next, leadRank).by } : {}),
      ...(importance.has(url) ? { rank: { importance: importance.get(url)!, personal: personal.get(url)! } } : {}),
      ...(placed ? { block: placed.key } : {}),
      ...(placed?.isLead ? { lead: true as const } : {}),
      ...(placed?.rest ? { rest: placed.rest } : {}),
      ...(top ? { top } : {}),
      ...(barred ? { barred } : {}),
      ...(placed?.story.follows !== undefined ? { follows: placed.story.follows } : {}),
      ...(placed?.story.carriedFrom !== undefined ? { carriedFrom: placed.story.carriedFrom } : {}),
    };
  };

  const articleOf = (item: NewsItem): ExplainedArticle => {
    const url = item.canonicalUrl;
    const omitted = trace.omitted.get(url);
    const traced = stories.get(url);
    const postedAt = Date.parse(item.sourcePostCreatedAt);
    const publishedAt = cameOutAt(item);
    const section = traced ? traced.section : item.section;
    const subject = traced?.subject;
    const sectionBy = (subject ?? section) !== item.section ? "others" : item.filed?.by;
    return {
      url,
      title: item.title.slice(0, explain.titleMaxChars),
      outlet: outletIndex(item.outletDomain),
      postedAt: Number.isNaN(postedAt) ? null : postedAt,
      ...(publishedAt < postedAt ? { publishedAt } : {}),
      ...(item.postUrl ? { postUrl: item.postUrl } : {}),
      ...(section ? { section, ...(sectionBy ? { sectionBy } : {}), ...(subject ? { subject } : {}) } : {}),
      ...(item.regional ? { regional: item.regional } : {}),
      ...(item.flags ? { flags: item.flags } : {}),
      ...(item.lang ? { lang: item.lang } : {}),
      ...(item.viaTag ? { viaTag: item.viaTag } : {}),
      favourites: item.engagement.favourites,
      reblogs: item.engagement.reblogs,
      posts: postsOf(item, arrivals).slice(0, explain.maxPosts),
      postCount: Object.keys(item.sharers).length,
      popularity: item.popularity,
      score: item.score,
      points: ranker.engagementTerms(reactionsOf(item)),
      popularityBy: ranker.explainPopularity(item, baselines),
      ...(interest ? interestOf(item, interest, ranker, explain.maxTopics) : {}),
      ...(omitted ? { omitted } : {}),
      ...(traced ? { story: storyOf(traced) } : {}),
    };
  };

  const byUrl = new Map(items.map((i) => [i.canonicalUrl, i]));
  const order = [...new Set([...stories.keys(), ...byUrl.keys()])];
  // More than fit: what is on the page is never missing.
  const kept = order.length <= explain.maxArticles ? order : [...order.filter((u) => blocks.has(u)), ...order.filter((u) => !blocks.has(u))].slice(0, explain.maxArticles);
  const keep = new Set(kept);
  const tagged = [...importance.keys()].filter(byTag).length;
  return {
    id: edition.id,
    composedAt: edition.composedAt,
    outlets,
    ranked: importance.size - tagged,
    rankedByTag: tagged,
    lead: trace.lead,
    measures: trace.measures,
    notAsked: NOT_ASKED,
    relaxed: edition.relaxed,
    articles: order.filter((u) => keep.has(u)).map((u) => articleOf(byUrl.get(u)!)),
    dropped: order.length - keep.size,
  };
}

/** Each address's place in the list, counted apart for those a hashtag brought. */
function ranks(urls: readonly string[], apart: (url: string) => boolean): Map<string, number> {
  const next = { own: 0, tag: 0 };
  return new Map(urls.map((u) => [u, ++next[apart(u) ? "tag" : "own"]]));
}

/** The most noticed first. A stranger isn't named here either (`editionPage.postedBy`). */
function postsOf(item: NewsItem, arrivals: Arrivals): ExplainedPost[] {
  return Object.entries(item.sharers)
    .sort(([, a], [, b]) => b.favourites + b.reblogs - (a.favourites + a.reblogs) || b.at - a.at)
    .map(([id, { acct, favourites, reblogs, at }]) => ({ acct: item.viaTag ? "" : acct, favourites, reblogs, readAt: at, ...(item.viaTag ? {} : arrivals[id]) }));
}

function interestOf(item: NewsItem, interest: TopicScoreFn, ranker: Ranker, max: number): Pick<ExplainedArticle, "scoreBy" | "topics"> {
  const terms: TopicTerm[] = [];
  const scoreBy = ranker.scoreTerms(item.popularity, interest(item.topics, terms), Boolean(item.viaTag));
  const says = (t: TopicTerm): boolean => t.affinity !== 0 || t.effective !== 0;
  const weight = (t: TopicTerm): number => Math.max(t.contribution, -t.effective);
  const loud = terms.filter(says).sort((a, b) => weight(b) - weight(a));
  return { scoreBy, topics: [...loud, ...terms.filter((t) => !says(t)).map((t) => t.id)].slice(0, max) };
}
