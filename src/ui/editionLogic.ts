import { PLACE_SECTIONS, SECTION_IDS, rubricOf, type NewsItem, type SectionId, type StoryFlags, type StoryForm } from "../domain/models.js";
import { SUBJECT_ROOTS, wholeOf } from "../domain/taxonomy.js";
import { isHidden } from "../pipeline/stages/Ranker.js";
import { placedSection } from "../pipeline/stages/SectionClassifier.js";
import { matchedOutletId, outletIdentity } from "../pipeline/outletIdentity.js";
import { atLeast, type Standing } from "../sources/standing.js";
import type { GateProblem } from "../sources/gate.js";
import { siteOf } from "../sources/sourceKind.js";
import { breakdown, type Breakdown, type Check, type Saying, type Term } from "../domain/terms.js";
import { cameOutAt, isItemExpired } from "../util/age.js";
import { getConfig } from "../config/Config.js";
import { debug } from "../util/debug.js";
import { hash } from "../util/hash.js";

/**
 * The front page as an **edition**: an immutable layout composed from the pool
 * of cached items (docs/ARCHITECTURE.md, "Editions"). Everything here is a pure
 * function of its arguments and the config — no DOM, no storage, no clock (the
 * time is passed in) — and deterministic: the same pool, in any order, gives
 * the same edition, because every ranking ends in the story's address.
 *
 * - `compose` builds an edition; `previewUpdate` says what a new one would
 *   bring without touching the current one.
 * - `decideEdition` / `decideAfterRefresh` say *when* a new one is due.
 *
 * `app/EditionStore` keeps the result; the views only draw it.
 */

// ---- the edition --------------------------------------------------------------

export type Daypart = "morning" | "midday" | "evening";
export const DAYPARTS: readonly Daypart[] = ["morning", "midday", "evening"];

/** One event: a lead article, and other outlets' articles on the same event. */
export interface Story {
  leadUrl: string;
  /** The other articles of the cluster, lead excluded. Empty without a clusterer. */
  memberUrls: readonly string[];
  /** Where it stands, or would below the overview; if none of its sections is in the edition, the one it belongs to. Absent when nobody can tell. */
  section?: SectionId;
  /** Kept from an earlier top block: when the edition that first had it was composed (epoch ms). */
  carriedFrom?: number;
  /** In the `continuity` block: the title of the story the user read earlier. */
  follows?: string;
}

/**
 * `briefing` is the top block, `continuity` the next steps of stories the user has
 * read (`EditionContext.followUpOf`), `topics` the stories a followed hashtag brought
 * (`NewsItem.viaTag`) — the only place for them (docs/HASHTAG-FOLLOW.md §3) —, `more`
 * the last block ("More news").
 */
export type BlockKind = "briefing" | "section" | "videos" | "continuity" | "topics" | "more";

export interface EditionBlock {
  kind: BlockKind;
  /** Stable within the edition: the kind, or `section:<id>`. */
  key: string;
  /** Set on sections. */
  section?: SectionId;
  /**
   * The story that stands out, by address — the block's first — or null when none may.
   * On the top block, the sections and the last block; absent on the others.
   */
  lead?: string | null;
  /** The first row; never empty. Only these make a story "new" and count for an outlet's share of the page. */
  stories: readonly Story[];
  /** What the view shows below it from the start. */
  overflow: readonly Story[];
  /** Everything else that belongs here, behind a line of its own ("Business: 12 more stories"): what there is no room for, and what is no news of the day (`Late`). `EditionStore` keeps it apart. */
  rest: readonly Story[];
}

/** A cap the pool didn't allow to keep, with what the page has instead. */
export interface Relaxation {
  cap:
    | "briefing.perOutletMax"
    | "briefing.perSectionMax"
    | "briefing.minDistinctSections"
    | "section.perOutletMax"
    /** Places of an outlet on the page, exceeded for the big story of a section. */
    | "section.bigStory"
    | "videos.perOutletMax"
    | "carryOverMax"
    | "outletShareMax";
  limit: number;
  actual: number;
}

export interface Edition {
  /** Derived from the time and the layout, so equal editions have equal ids. */
  id: string;
  composedAt: number;
  daypart: Daypart;
  /** The lead story's address — always the briefing's first — or null when none qualified. */
  lead: string | null;
  blocks: readonly EditionBlock[];
  relaxed: readonly Relaxation[];
  /** Short hashes of every address in the pool at composition: what isn't here is new. */
  known: readonly string[];
  /** The country whose affairs are `national` here, an ISO 3166 code. */
  country?: string;
}

/** Groups items into stories. Items it leaves out become stories of their own. */
export type Clusterer = (items: readonly NewsItem[]) => Story[];

/** Everything a composition needs besides the pool. Only `now` is required. */
export interface EditionContext {
  now: number;
  /** The country the user is at home in: whose affairs the `national` section holds (`app/HomeDesk`). */
  country?: string | null;
  /** Blocked outlets, dismissed stories: true, or why. (Hidden topics and expiry are checked here anyway.) */
  excluded?: (item: NewsItem) => boolean | Exclusion | null;
  /** The user's primary sources ("Leitquellen"): outlet ids (`pipeline/outletIdentity`). */
  primarySources?: ReadonlySet<string>;
  /** What the story's source stands for (`sources/standing`). Default: everybody is a newsroom. */
  standingOf?: (item: NewsItem) => Standing;
  /** Default: `item.section`. */
  sectionOf?: (item: NewsItem) => SectionId | null | undefined;
  /** Default: `item.flags`. */
  flagsOf?: (item: NewsItem) => StoryFlags | undefined;
  /** Obviously the same story: the two never both appear in the top block. */
  sameStory?: (a: NewsItem, b: NewsItem) => boolean;
  cluster?: Clusterer;
  /** The title of a story read earlier that this item continues, or null (`pipeline/followUps`). */
  followUpOf?: (item: NewsItem) => string | null;
}

/** What the user ruled out — sent the story away, hid the outlet, chose other languages, gave up the hashtag —, or the gate (`sources/gate`). */
export type Exclusion = "dismissed" | "blocked" | "language" | "tagGone" | GateProblem;

/** The stories visible before anything is expanded, in page order. */
export function visibleStories(edition: Pick<Edition, "blocks">): Story[] {
  return edition.blocks.flatMap((b) => b.stories);
}

// ---- parts of the day ---------------------------------------------------------

/** The part of the day at `date` (local time); before the first boundary it is still evening. */
export function daypartOf(
  date: Date | number,
  hours: readonly number[] = getConfig().ui.edition.daypartHours,
): Daypart {
  const hour = new Date(date).getHours();
  const index = ascending(hours).filter((h) => h <= hour).length - 1;
  return DAYPARTS[index] ?? "evening";
}

/**
 * When the part of the day containing `at` began (epoch ms); −∞ without
 * boundaries. Built from calendar dates, so it holds across midnight and clock
 * changes.
 */
export function daypartStart(
  at: number,
  hours: readonly number[] = getConfig().ui.edition.daypartHours,
): number {
  const d = new Date(at);
  const starts = [0, -1].flatMap((day) =>
    hours.map((h) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + day, h).getTime()),
  );
  return Math.max(...starts.filter((s) => s <= at));
}

/**
 * Which day's edition it is, seen from `now`: the evening edition composed at
 * one in the morning is yesterday evening's by breakfast.
 */
export function editionDay(composedAt: number, now: number): "today" | "yesterday" | "older" {
  const day = (at: number): number => {
    const start = daypartStart(at);
    const d = new Date(Number.isFinite(start) ? start : at);
    return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY_MS;
  };
  const days = day(now) - day(composedAt);
  return days <= 0 ? "today" : days === 1 ? "yesterday" : "older";
}

const DAY_MS = 24 * 60 * 60 * 1000;

// ---- when a new edition is due ------------------------------------------------

/** What the timing rules look at. Without `blocks` an edition counts as having stories. */
export type TimedEdition = Pick<Edition, "composedAt"> & Partial<Pick<Edition, "blocks">>;

export interface EditionState {
  now: number;
  edition: TimedEdition | null;
  /** Last user input in any tab (`EditionStore.loadLastSeen`), or null if unknown. */
  lastSeenAt: number | null;
  /** Last successful refresh (`WallCacheStore.loadLastFetch`), or null if never. */
  lastRefreshAt: number | null;
  /** False when the browser says it is offline. */
  online: boolean;
  /** `qualifyingCount` of the cached pool — a function, as it is only sometimes needed. */
  qualifying: () => number;
}

export interface EditionDecision {
  /**
   * `refresh-then-compose`: a new edition is due but the pool is old. Refresh,
   * wait up to `composeWaitMs`, then ask `decideAfterRefresh`.
   */
  action: "keep" | "compose" | "refresh-then-compose";
  /** What made a new edition due: none yet, a real break, or a new part of the day. */
  reason: "first" | "break" | "daypart" | null;
  /**
   * Set when an edition is kept although it is old and so is the pool (offline,
   * failed refresh): when it was composed. `editionDay` + `daypartOf` name it
   * ("from yesterday evening").
   */
  stale: { since: number } | null;
}

/**
 * Whether to compose without being asked. Call it when a page opens, when a tab
 * has been hidden for `awayMs`, and when it is shown again — never for a tab
 * being looked at. A new browser session is no reason by itself.
 *
 * - **break**: away ≥ `awayMs`, edition ≥ `minEditionAgeMs` old, and at least
 *   `minNewForAuto` qualifying stories;
 * - **daypart**: composed in an earlier part of the day, away ≥
 *   `daypartAwayMs`, and at least one qualifying story.
 *
 * With a pool older than `staleRefreshMs` the count means nothing yet, so the
 * answer is to refresh first — or offline, to keep the edition as `stale`.
 *
 * An edition without stories (composed before the first ones arrived, or when
 * all had been read) is no reason to wait for either: one story ends it.
 */
export function decideEdition(s: EditionState): EditionDecision {
  const knobs = getConfig().ui.edition;
  const oldPool = since(s.lastRefreshAt, s.now) > knobs.staleRefreshMs;
  if (!s.edition || isBlank(s.edition)) {
    if (oldPool && s.online) return { action: "refresh-then-compose", reason: "first", stale: null };
    if (!s.edition || s.qualifying() >= 1) return { action: "compose", reason: "first", stale: null };
    return { action: "keep", reason: null, stale: null };
  }
  const { composedAt } = s.edition;
  // Never seen: count from the edition, when somebody was last known to be here.
  const away = since(s.lastSeenAt ?? composedAt, s.now);
  const onBreak = away >= knobs.awayMs && since(composedAt, s.now) >= knobs.minEditionAgeMs;
  const newPart =
    away >= knobs.daypartAwayMs && (composedAt > s.now || daypartStart(s.now) > composedAt);
  const keep: EditionDecision = { action: "keep", reason: null, stale: staleness(s) };
  if (!onBreak && !newPart) return keep;

  const reason = newPart ? "daypart" : "break";
  if (oldPool) return s.online ? { action: "refresh-then-compose", reason, stale: null } : keep;
  const count = s.qualifying();
  if (newPart && count >= 1) return { action: "compose", reason: "daypart", stale: null };
  if (onBreak && count >= knobs.minNewForAuto) return { action: "compose", reason: "break", stale: null };
  return keep;
}

/**
 * The second half of `refresh-then-compose`: the refresh finished (`done`),
 * failed, or is still running after `composeWaitMs` (`timeout`). `qualifying`
 * counts the pool as it is now; one new story is enough.
 */
export function decideAfterRefresh(
  outcome: "done" | "failed" | "timeout",
  s: Pick<EditionState, "edition" | "qualifying"> & { reason: EditionDecision["reason"] },
): EditionDecision {
  if (!s.edition || (isBlank(s.edition) && s.qualifying() >= 1)) return { action: "compose", reason: "first", stale: null };
  if (outcome !== "failed" && s.qualifying() >= 1) {
    return { action: "compose", reason: s.reason, stale: null };
  }
  return {
    action: "keep",
    reason: null,
    stale: outcome === "done" ? null : { since: s.edition.composedAt },
  };
}

function isBlank(edition: TimedEdition): boolean {
  return edition.blocks?.length === 0;
}

/** Whether the edition on screen should say it is old: nothing newer could be fetched for a while. */
export function staleness(
  s: Pick<EditionState, "now" | "edition" | "lastRefreshAt">,
): { since: number } | null {
  const { staleRefreshMs, minEditionAgeMs } = getConfig().ui.edition;
  if (!s.edition || since(s.lastRefreshAt, s.now) <= staleRefreshMs) return null;
  if (since(s.edition.composedAt, s.now) < minEditionAgeMs) return null;
  return { since: s.edition.composedAt };
}

/** Time passed since `at`; unknown (null, or a time from a wrong clock) counts as very long. */
function since(at: number | null, now: number): number {
  return at === null || at > now ? Infinity : now - at;
}

// ---- what a new edition would bring -------------------------------------------

export interface UpdatePreview {
  /** Stories that weren't in the pool when `current` was composed and would now be
   *  in the top block or a visible section row. */
  newUrls: string[];
  /** The lead a new edition would have, when that is another story than the current one. */
  newLead: { url: string; title: string; isNew: boolean } | null;
}

/**
 * A dry run for the update line; `current` stays as it is. Only stories that
 * *arrived* since count as new: older ones that would move up because the user
 * read what was above them are no news.
 */
export function previewUpdate(
  pool: readonly NewsItem[],
  current: Edition | null,
  ctx: EditionContext,
): UpdatePreview {
  const { edition } = composeWithReport(pool, current, ctx);
  const known = new Set(current?.known ?? []);
  // "Load older" stories arrive late but are no news either.
  const old = new Set(pool.filter((i) => i.backfilledAt !== undefined).map((i) => i.canonicalUrl));
  const isNew = (s: Story): boolean =>
    [s.leadUrl, ...s.memberUrls].every((url) => !known.has(hash(url)) && !old.has(url));
  const newUrls = edition.blocks
    .filter((b) => b.kind === "briefing" || b.kind === "section")
    .flatMap((b) => b.stories)
    .filter(isNew)
    .map((s) => s.leadUrl);
  // The same story may be led by another article now, a main source's that came later.
  const leading = edition.lead === null ? undefined : visibleStories(edition).find((s) => s.leadUrl === edition.lead);
  const same = leading && [leading.leadUrl, ...leading.memberUrls].some((url) => url === current?.lead);
  const lead = leading && !same ? leading.leadUrl : null;
  const item = lead === null ? undefined : pool.find((i) => i.canonicalUrl === lead);
  return {
    newUrls,
    newLead: item ? { url: item.canonicalUrl, title: item.title, isNew: newUrls.includes(item.canonicalUrl) } : null,
  };
}

/** How many new stories a new edition would place in the top block or a visible section row. */
export function qualifyingCount(
  pool: readonly NewsItem[],
  current: Edition | null,
  ctx: EditionContext,
): number {
  return previewUpdate(pool, current, ctx).newUrls.length;
}

// ---- ranking ------------------------------------------------------------------

/**
 * How much a story matters to everyone — what the top block and every big story go by
 * (docs/SCORING.md §7):
 *
 *   (1 + w_pop·p_max + w_cov·ln(newsrooms) + w_share·ln(1 + sharers) + bonus) · e^(−max(0, age − fresh)/τ)
 *
 * The base of 1 keeps popularity on Mastodon a minority term. The user's
 * interests are left out on purpose; `bonus` is for the outlets they chose as
 * primary sources. `members` are the story's articles; the newest sets the age.
 */
export function importance(
  members: readonly NewsItem[],
  ctx: Pick<EditionContext, "now" | "primarySources" | "standingOf">,
): number {
  return importanceTerms(members, ctx).value;
}

/** `importance` as its terms, of which it is the total. A term added here counts, and is shown (domain/terms). */
export function importanceTerms(
  members: readonly NewsItem[],
  ctx: Pick<EditionContext, "now" | "primarySources" | "standingOf">,
): Breakdown {
  const { briefing, lead } = getConfig().ui.edition;
  const popularity = Math.max(...members.map((m) => m.popularity));
  const newsrooms = newsroomsOf(members, ctx);
  const sharers = new Set(members.flatMap((m) => Object.keys(m.sharers))).size;
  const primary = primaryOf(members, ctx);
  const age = ageOf(members, ctx.now);
  return breakdown([
    { key: "base", op: "start", value: 1 },
    { key: members.length > 1 ? "bestPopularity" : "popularity", op: "add", value: briefing.popularityWeight * popularity, with: { weight: briefing.popularityWeight, value: popularity } },
    { key: "coverage", op: "add", value: briefing.coverageWeight * Math.log(Math.max(1, newsrooms)), with: { weight: briefing.coverageWeight, count: { count: newsrooms } } },
    { key: "sharers", op: "add", value: briefing.sharerWeight * Math.log1p(sharers), with: { weight: briefing.sharerWeight, count: { count: sharers } } },
    primary === null
      ? { key: "noPrimary", op: "add", value: 0 }
      : { key: "primary", op: "add", value: lead.primarySourceBonus, with: { entry: primary } },
    { key: "freshFor", op: "info", value: briefing.freshMs, shown: { span: briefing.freshMs }, with: { over: { span: Math.max(0, age - briefing.freshMs) } } },
    ageTerm(age, briefing.recencyTauMs, briefing.freshMs),
  ]);
}

/** How many different newsrooms report the story. An archive, a blog, a second site of the same house add nothing. */
function newsroomsOf(members: readonly NewsItem[], ctx: Pick<EditionContext, "standingOf">): number {
  return new Set(members.filter((m) => isNewsroom(m, ctx)).map((m) => siteOf(m.outletDomain))).size;
}

/** Invented stories come from no newsroom, however the outlet's pages look. */
function isNewsroom(item: NewsItem, { standingOf }: Pick<EditionContext, "standingOf">): boolean {
  if (item.flags?.satire) return false;
  return standingOf === undefined || atLeast(standingOf(item), "probable");
}

/** The main source among those that report a story, as the user's list names it. */
function primaryOf(members: readonly NewsItem[], { primarySources }: Pick<EditionContext, "primarySources">): string | null {
  return primarySources ? firstOf(members, (m) => matchedOutletId(outletIdentity(m), primarySources)) : null;
}

/** Older counts less: e^(−age/τ), once it is older than `fresh`. */
function ageTerm(age: number, tau: number, fresh = 0): Term {
  return { key: "age", op: "times", value: decay(Math.max(0, age - fresh), tau), with: { age: { span: age }, half: { span: tau * Math.LN2 } } };
}

/**
 * What a story counts for below the top block: the best personal score among its articles, decayed with age. An old article waits behind a
 * line anyway (`oldAfterMs`): among those what many share goes first, not what is a year younger, so no more than that age is taken off. And
 * what a local paper files under one of its towns counts less among the news of the country.
 */
function personalTerms(members: readonly NewsItem[], age: number, isLocal = false): Breakdown {
  const { section, oldAfterMs } = getConfig().ui.edition;
  return breakdown([
    { key: members.length > 1 ? "bestScore" : "score", op: "start", value: Math.max(...members.map((m) => m.score)) },
    ...(isLocal ? [{ key: "local", op: "times", value: section.localFactor } satisfies Term] : []),
    ...(age > oldAfterMs ? [{ key: "ageCounted", op: "info", value: oldAfterMs, shown: { span: oldAfterMs } } satisfies Term] : []),
    { ...ageTerm(Math.min(age, oldAfterMs), section.recencyTauMs), with: { age: { span: age }, half: { span: section.recencyTauMs * Math.LN2 } } },
  ]);
}

/**
 * Age of the newest member, since it came out (`cameOutAt`). A date a little ahead is a clock that isn't quite
 * right: brand new. An unreadable one counts as old — as does one further ahead
 * than anything is kept, or it would lead the page until it is reached.
 */
function ageOf(members: readonly NewsItem[], now: number): number {
  const { maxItemAgeMs } = getConfig().cache;
  const ages = members.map((m) => {
    const age = now - cameOutAt(m);
    return age >= -maxItemAgeMs ? Math.max(0, age) : maxItemAgeMs; // NaN too
  });
  return Math.min(...ages);
}

function decay(age: number, tau: number): number {
  return Math.exp(-age / tau);
}

/**
 * Why a story is no news of the day, and waits behind the line at the end of its section from the start: its article is `old`, however
 * fresh the post, or it is no story at all but an outlet's `plea` for support.
 */
type Late = "old" | "plea";

/** A story with everything the selection looks at, worked out once. */
interface Candidate {
  story: Story;
  lead: NewsItem;
  members: NewsItem[];
  outlet: string;
  section: SectionId | null;
  /** Where it may stand, best first: `section`, then what its publishers call it (`homesOf`). */
  homes: readonly SectionId[];
  /** Opinion, satire or behind a paywall: never in the top block. */
  flagged: boolean;
  /** Made up: only among "More news", with its label, and never one of several reports of an event. */
  satire: boolean;
  /** A live blog or a recurring format: in the top block, but never its lead. */
  live: boolean;
  /** A podcast, a quiz, the daily round-up (`lead.formatPatterns`): never in the top block nor a big story. */
  format: boolean;
  /** An interview, a feature …: no report of an event, hence never a big story. */
  form: StoryForm | null;
  /** Never on the overview, a big story, among the videos, nor what a section shows at first. */
  late: Late | null;
  /** News of the user's country only because one outlet has it among its local news (`filed.by`). */
  local: boolean;
  /** A newsroom stands behind it. */
  newsroom: boolean;
  /** How many report it. */
  newsrooms: number;
  /** Shown without its picture, never as a big story, and not among the videos. */
  sensitive: boolean;
  age: number;
  importance: number;
  /** Personalised rank below the top block: the score (with the interest boost), decayed. */
  interest: number;
}

const byImportance = (a: Candidate, b: Candidate): number => b.importance - a.importance || tie(a, b);
/** Who has the big picture: what most newsrooms report, from two on; among equals, and below that, the most important. Never simply the newest. */
const byCoverage = (a: Candidate, b: Candidate): number => coverageOf(b) - coverageOf(a) || TOP.order(a, b);
/** Newsrooms, as far as they count for that. */
const coverageOf = (c: Candidate): number => (c.newsrooms >= getConfig().ui.edition.lead.clusterMinOutlets ? c.newsrooms : 0);
const byInterest = (a: Candidate, b: Candidate): number => b.interest - a.interest || tie(a, b);
/** What each part of the page goes by. */
const TOP: { measure: Measure; order: typeof byImportance } = { measure: "importance", order: byImportance };
const BELOW: { measure: Measure; order: typeof byImportance } = { measure: "personal", order: byInterest };
/** Newer first, then by address: no two stories are ever equal. */
const tie = (a: Candidate, b: Candidate): number => a.age - b.age || byText(a.story.leadUrl, b.story.leadUrl);
const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

// ---- composition --------------------------------------------------------------

/** What a composition saw — for the debug channel and `scripts/dev/edition-stats.mjs`. */
export interface CompositionReport {
  pool: number;
  expired: number;
  /** Blocked, dismissed or hidden by the user's interests. */
  excluded: number;
  /** Stories dropped because one of their articles was read. */
  read: number;
  candidates: number;
  /** Candidates per section; `none` for those without one. */
  sections: Record<string, number>;
  /** Candidates that could have led the page. */
  leadEligible: number;
  /** Candidates that are nowhere on the page: hashtags' finds, of which there are only a few by design. */
  unplaced: number;
}

// What a composition notes down on the way, when it is given a `CompositionTrace` — for the user's
// "Explain the ranking" (explain/). It only ever takes notes: the edition is the same without.

/** Why an article of the pool has no place of its own on the page. */
export type Omission =
  | "expired"
  | "hidden"
  | "excluded"
  | Exclusion
  /** It, or another article of its story, was read. */
  | "read"
  /** Another article stands for its story. */
  | "member"
  /** Brought by a hashtag: there are enough of those; one like it is on the page already; opinion, satire
   *  or paywalled; or the page has no story of the user's own sources. */
  | "tagLimit"
  | "tagRepeat"
  | "tagFlagged"
  | "tagOld"
  | "tagAlone";

/** Why a story isn't in the top block; `newsroom`: enough others have one behind them; `rank`: others were more important. */
export type TopBar = "newsroom" | "plain" | "single" | Late | "outlet" | "section" | "carried" | "sameStory" | "rank";

/** By what a block's stories are ordered; what it is called: `ranking.measures`. */
export type Measure = "importance" | "personal";

/** A story as the selection saw it. */
export interface TracedStory {
  story: Story;
  lead: NewsItem;
  members: readonly NewsItem[];
  section: SectionId | null;
  /** What it belongs to, if the edition has no such section and it stands in `section` instead. */
  subject?: SectionId;
  /** The story by every measure there is, with its terms. */
  by: Record<Measure, Breakdown>;
  /** Everything it takes to lead the page; it could have if all of them hold. */
  checks: Check[];
  /** What the big picture of its section, or of "More news", takes besides, where the overview asks something else; absent for a hashtag's find, which stands in neither. */
  sectionChecks?: Check[];
  /** Its importance if one thing were different, by the very same rule. */
  whatIf: { key: string; value: number; with?: Saying }[];
}

/** One story taken into the top block. */
export interface TopStep {
  url: string;
  /** `carried`: it was there before and still matters. `sections`: the best of a section still missing. */
  how: "lead" | "carried" | "sections" | "best";
  /** Its importance less what an outlet or section already there costs. */
  value: number;
  /** The cap that had to be loosened to get there. */
  relaxed: "carried" | "section" | "outlet" | null;
}

export interface CompositionTrace {
  omitted: Map<string, { why: Omission; /** The read article, or the one that stands for the story. */ by?: string }>;
  /** Every story that is no hashtag's find in order of importance, the read ones among them; then the hashtags'. */
  stories: TracedStory[];
  /** The addresses of the same, ordered by each measure. */
  order: Record<Measure, string[]>;
  /** What the top block, the big story of a section and all the others go by. */
  measures: { top: Measure; below: Measure };
  /** How many could have led at the step that decided (`pickLead`); and why the lead does (`ranking.placeWhy`), null without one. */
  lead: { eligible: number; why: "lead" | "leadCovered" | "leadFresh" | null };
  steps: TopStep[];
  barred: Map<string, TopBar>;
}

export function newTrace(): CompositionTrace {
  return {
    omitted: new Map(),
    stories: [],
    order: { importance: [], personal: [] },
    measures: { top: TOP.measure, below: BELOW.measure },
    lead: { eligible: 0, why: null },
    steps: [],
    barred: new Map(),
  };
}

/** Compose a new edition from the pool. `previous` is the one it replaces, if any. */
export function compose(
  pool: readonly NewsItem[],
  previous: Edition | null,
  ctx: EditionContext,
  trace?: CompositionTrace,
): Edition {
  const { edition, report } = composeWithReport(pool, previous, ctx, trace);
  debug.sample("edition", {
    id: edition.id,
    daypart: edition.daypart,
    lead: edition.lead,
    blocks: edition.blocks.map((b) => ({ key: b.key, stories: b.stories.length, overflow: b.overflow.length, rest: b.rest.length })),
    relaxed: edition.relaxed,
    ...report,
  });
  return edition;
}

/** `compose` plus what it saw on the way (and without the debug sample). */
export function composeWithReport(
  pool: readonly NewsItem[],
  previous: Edition | null,
  given: EditionContext,
  trace?: CompositionTrace,
): { edition: Edition; report: CompositionReport } {
  const ctx = askedOnce(given);
  const { candidates: all, known, counts } = prepare(pool, ctx, trace);
  // Stories nobody the user follows has shared never compete with the others.
  const candidates = all.filter((c) => c.lead.viaTag === undefined);
  const top = pickBriefing(candidates, previous, ctx, trace);
  const next = pickFollowUps(candidates, top.picks, ctx);
  const page = layoutBelow(candidates, [...top.picks, ...next], previous, ctx);
  const inPlace = (c: Candidate): Story => {
    const section = page.homeOf(c) ?? c.section;
    return section === null ? c.story : { ...c.story, section };
  };

  const blocks: EditionBlock[] = [];
  const add = (kind: BlockKind, row: Row, section?: SectionId): void => {
    if (row.visible.length === 0) return;
    blocks.push({
      kind,
      key: section ? `section:${section}` : kind,
      ...(section ? { section } : {}),
      ...(row.lead !== undefined ? { lead: row.lead?.story.leadUrl ?? null } : {}),
      stories: row.visible.map(inPlace),
      overflow: row.overflow.map(inPlace),
      rest: row.rest.map(inPlace),
    });
  };
  const { afterSection } = getConfig().ui.edition.videos;
  const row = (visible: Candidate[]): Row => ({ visible, overflow: [], rest: [] });
  add("briefing", { ...row(top.picks), lead: top.lead ?? bigStoryOf(top.picks, OVERVIEW_RULES, ctx) });
  add("continuity", row(next));
  // Never alone: a page of nothing but strangers' finds is no edition.
  if (candidates.length > 0) add("topics", row(pickTopics(all, [...top.picks, ...next], ctx, trace)));
  else if (trace) for (const c of all) trace.omitted.set(c.story.leadUrl, { why: "tagAlone" });
  const byUrl = new Map(trace && candidates.map((c) => [c.story.leadUrl, c]));
  for (const t of trace?.stories ?? []) {
    const c = byUrl.get(t.story.leadUrl);
    const section = c ? page.homeOf(c) : null;
    if (section !== null && section !== c!.section) Object.assign(t, { section, subject: c!.section });
  }
  for (const { id, row } of page.sections.slice(0, afterSection)) add("section", row, id);
  add("videos", page.videos);
  for (const { id, row } of page.sections.slice(afterSection)) add("section", row, id);
  add("more", page.more);

  const inOrder = (b: EditionBlock): readonly Story[] => [...b.stories, ...b.overflow, ...b.rest];
  const placed = blocks.reduce((n, b) => n + inOrder(b).length, 0);
  const layout = blocks.map((b) => [b.key, ...inOrder(b).map((s) => s.leadUrl)]);
  return {
    edition: {
      id: `${ctx.now.toString(36)}-${hash(JSON.stringify(layout))}`,
      composedAt: ctx.now,
      daypart: daypartOf(ctx.now),
      lead: top.lead?.story.leadUrl ?? null,
      blocks,
      relaxed: [...top.relaxed, ...page.relaxed],
      known,
      ...(ctx.country ? { country: ctx.country } : {}),
    },
    report: {
      ...counts,
      candidates: all.length,
      sections: tally(candidates, (c) => c.section ?? "none"),
      leadEligible: top.leadEligible,
      unplaced: all.length - placed,
    },
  };
}

/** What each story's source stands for is asked by several rules, and doesn't change on the way. */
function askedOnce(ctx: EditionContext): EditionContext {
  const { standingOf } = ctx;
  if (!standingOf) return ctx;
  const known = new Map<NewsItem, Standing>();
  return {
    ...ctx,
    standingOf(item) {
      const standing = known.get(item) ?? standingOf(item);
      known.set(item, standing);
      return standing;
    },
  };
}

/** The pool as unread, showable stories in a fixed order. */
function prepare(
  pool: readonly NewsItem[],
  ctx: EditionContext,
  trace?: CompositionTrace,
): {
  candidates: Candidate[];
  known: string[];
  counts: Pick<CompositionReport, "pool" | "expired" | "excluded" | "read">;
} {
  const byUrl = new Map<string, NewsItem>();
  const ordered = [...pool].sort(
    (a, b) =>
      byText(a.canonicalUrl, b.canonicalUrl) ||
      byText(a.sourcePostCreatedAt, b.sourcePostCreatedAt) ||
      byText(a.postUrl ?? "", b.postUrl ?? ""),
  );
  for (const item of ordered) if (!byUrl.has(item.canonicalUrl)) byUrl.set(item.canonicalUrl, item);
  const alive = [...byUrl.values()].filter((i) => !isItemExpired(i, ctx.now));
  const shown = alive.filter((i) => !isHidden(i) && !ctx.excluded?.(i));

  // Read items take part in the clustering: another outlet's report on an event
  // the user has read about is read news too.
  const stories = groupStories(shown, ctx.cluster);
  const unread = stories.filter(({ members }) => !members.some((m) => m.read)).map(ownFirst);
  const isFormat = formatTest();
  const candidate = ({ story, members }: { story: Story; members: NewsItem[] }): Candidate => {
    const lead = members[0]!;
    const age = ageOf(members, ctx.now);
    const flags = ctx.flagsOf ? ctx.flagsOf(lead) : lead.flags;
    const homes = homesOf(members, ctx);
    const section = homes[0] ?? null;
    const newsrooms = newsroomsOf(members, ctx);
    const local = section === "national" && lead.filed?.by === "local" && newsrooms < getConfig().ui.edition.lead.clusterMinOutlets;
    return {
      story: section === null ? story : { ...story, section },
      lead,
      members,
      outlet: lead.outletDomain,
      section,
      homes,
      flagged: isFlagged(flags),
      satire: flags?.satire === true,
      live: flags?.live === true,
      format: isFormat(lead),
      form: flags?.form ?? null,
      late: flags?.form === "plea" ? "plea" : ageOf([lead], ctx.now) > getConfig().ui.edition.oldAfterMs ? "old" : null,
      local,
      newsroom: isNewsroom(lead, ctx),
      newsrooms,
      sensitive: lead.sensitive === true,
      age,
      importance: importance(members, ctx),
      interest: personalTerms(members, age, local).value,
    };
  };
  const candidates = unread.map(candidate);
  if (trace) {
    for (const i of byUrl.values()) {
      const why = isItemExpired(i, ctx.now) ? "expired" : isHidden(i) ? "hidden" : ctx.excluded?.(i);
      if (why) trace.omitted.set(i.canonicalUrl, { why: why === true ? "excluded" : why });
    }
    const read = stories.filter(({ members }) => members.some((m) => m.read));
    for (const { members } of read) {
      const by = members.find((m) => m.read)!.canonicalUrl;
      for (const m of members) trace.omitted.set(m.canonicalUrl, { why: "read", ...(m.canonicalUrl === by ? {} : { by }) });
    }
    for (const { story, members } of stories) {
      if (trace.omitted.has(story.leadUrl)) continue;
      const stands = ownFirst({ story, members }).story.leadUrl;
      for (const m of members) if (m.canonicalUrl !== stands) trace.omitted.set(m.canonicalUrl, { why: "member", by: stands });
    }
    traceStories(trace, candidates, read.map(ownFirst).map(candidate), ctx);
  }
  return {
    candidates,
    known: alive.map((i) => hash(i.canonicalUrl)),
    counts: {
      pool: byUrl.size,
      expired: byUrl.size - alive.length,
      excluded: alive.length - shown.length,
      read: stories.length - unread.length,
    },
  };
}

/** Note every story with its terms, by the functions the selection itself uses. */
function traceStories(trace: CompositionTrace, unread: readonly Candidate[], read: readonly Candidate[], ctx: EditionContext): void {
  const { olderMs } = getConfig().explain;
  const isRead = new Set(read);
  const viaTag = (c: Candidate): number => Number(c.lead.viaTag !== undefined);
  const all = [...unread, ...read];
  const ordered = (order: typeof byImportance): Candidate[] => [...all].sort((a, b) => viaTag(a) - viaTag(b) || order(a, b));
  trace.stories = ordered(byImportance).map((c) => ({
    story: c.story,
    lead: c.lead,
    members: c.members,
    section: c.section,
    by: { importance: importanceTerms(c.members, ctx), personal: personalTerms(c.members, c.age, c.local) },
    checks: [
      { key: "unread", ok: !isRead.has(c) },
      { key: "single", ok: !c.format },
      ...LEAD_RULES.map((rule) => checked(rule, c, ctx.now)),
    ],
    ...(viaTag(c) ? {} : { sectionChecks: SECTION_RULES.filter((r) => !LEAD_RULES.includes(r)).map((rule) => checked(rule, c, ctx.now)) }),
    whatIf: [
      { key: "older", value: importance(c.members, { ...ctx, now: ctx.now + olderMs }), with: { span: { span: olderMs } } },
      { key: "mostPopular", value: importance(c.members.map((m) => ({ ...m, popularity: 1 })), ctx) },
    ],
  }));
  trace.order = { importance: trace.stories.map((s) => s.story.leadUrl), personal: ordered(byInterest).map((c) => c.story.leadUrl) };
}

function checked({ key, holds, saying }: Rule, c: Candidate, now: number): Check {
  return { key, ok: holds(c, now), ...(saying ? { with: saying() } : {}) };
}

/**
 * The sections a story may stand in. First the one most of the newsrooms that report it put it in; where they are
 * divided, the leading article's, else the first one named. One outlet that files a
 * court ruling under society doesn't decide for the others, nor does one that says nothing: a word in
 * a headline, or what the topics come to, counts only if no publisher files it anywhere. After it, for an edition
 * without that section, whatever else a publisher calls the story: the rubric its topics made more precise — "Work" is
 * "Business" to most papers —, then the others' sections.
 */
function homesOf(all: readonly NewsItem[], ctx: EditionContext): SectionId[] {
  const settled = (m: NewsItem): SectionId | null => (ctx.sectionOf ? ctx.sectionOf(m) : m.section) ?? null;
  const isRegional = isEventRegional(all, (m) => settled(m) === "region");
  const of = (m: NewsItem): SectionId | null => (settled(m) === "region" && !isRegional ? (placedSection(m.filed ?? {}, ctx.country ?? null) ?? null) : settled(m));
  const filed = all.filter((m) => of(m) !== null && (m.filed?.by === undefined || of(m) === "region"));
  const members = filed.length > 0 ? filed : all.filter((m) => of(m) !== null);
  const votes = new Map<SectionId, number>(members.map((m) => [of(m)!, 0]));
  for (const m of members) if (isNewsroom(m, ctx)) votes.set(of(m)!, votes.get(of(m)!)! + 1);
  // A stable sort: of equals the one named first.
  const named = [...votes].sort((a, b) => b[1] - a[1]).map(([id]) => id);
  const isRubric = (id: SectionId): boolean => members.some((m) => of(m) === id && m.filed?.by !== "topics");
  return [...new Set(named.flatMap((id) => (isRubric(id) ? [id, broaderOf(id)] : [id])))];
}

/** The section that stands for the whole rubric a subject belongs to; itself if there is none. */
function broaderOf(id: SectionId): SectionId {
  const rubric = rubricOf(id);
  return rubric === undefined || rubric === "national" || rubric === "world" ? id : wholeOf(rubric);
}

/**
 * Whether an event is from the user's region, if some of its reports are: one of them names a place there, or most of
 * the outlets file it there. A paper's home page for the region holds what is of interest to its readers, too: what
 * the central bank advises is no news of Bavaria because one outlet has it under "/bayern/".
 */
function isEventRegional(members: readonly NewsItem[], isHere: (m: NewsItem) => boolean): boolean {
  const here = members.filter(isHere);
  const sites = (items: readonly NewsItem[]): number => new Set(items.map((m) => siteOf(m.outletDomain))).size;
  return here.some((m) => !m.regional?.filedOnly) || 2 * sites(here) > sites(members);
}

/** Run the clusterer and make its answer safe: every item in exactly one story. */
function groupStories(
  items: readonly NewsItem[],
  cluster: Clusterer = () => [],
): { story: Story; members: NewsItem[] }[] {
  const left = new Map(items.map((i) => [i.canonicalUrl, i]));
  const take = (url: string): NewsItem[] => {
    const item = left.get(url);
    left.delete(url);
    return item ? [item] : [];
  };
  // "Also in …" under a real event must not lead to an invented one: a joke about it stands for itself.
  const groups = cluster(items)
    .map((s) => [s.leadUrl, ...s.memberUrls].filter((url) => !left.get(url)?.flags?.satire).flatMap(take))
    .filter((members) => members.length > 0);
  for (const url of [...left.keys()]) groups.push(take(url));
  return groups.map((members) => ({
    story: { leadUrl: members[0]!.canonicalUrl, memberUrls: members.slice(1).map((m) => m.canonicalUrl) },
    members,
  }));
}

/** What a hashtag brought adds nothing to a story the user's own sources have: no weight, no "Also in …". */
function ownFirst(group: { story: Story; members: NewsItem[] }): { story: Story; members: NewsItem[] } {
  const members = group.members.filter((m) => m.viaTag === undefined);
  if (members.length === 0 || members.length === group.members.length) return group;
  return {
    story: { ...group.story, leadUrl: members[0]!.canonicalUrl, memberUrls: members.slice(1).map((m) => m.canonicalUrl) },
    members,
  };
}

function isFlagged(f: StoryFlags | undefined): boolean {
  return Boolean(f?.opinion || f?.satire || f?.paywalled);
}

/** Whether a story is one of a recurring format (`lead.formatPatterns`): not for the top block. */
function formatTest(): (item: NewsItem) => boolean {
  const formats = getConfig().ui.edition.lead.formatPatterns.map((p) => new RegExp(p, "iu"));
  return (item) => formats.some((f) => f.test(item.title));
}

interface Rule {
  key: string;
  holds: (c: Candidate, now: number) => boolean;
  saying?: () => Saying;
}

/** Whether a section is one of a list of the config, in which a rubric stands for every section it covers. */
const isAmong = (section: SectionId | null, list: readonly string[]): boolean => section !== null && list.includes(rubricOf(section) ?? section);
const sectionsOf = (list: readonly string[]): SectionId[] => SECTION_IDS.filter((id) => isAmong(id, list));

/**
 * Whether it is the report of an event, as far as anybody can tell. A headline that is a quote and nothing else ("Criticism of X: “He never talks about home”") stands over an interview
 * or a portrait nine times in ten. Else it is a speech or a finding, and then others report it, too.
 */
function isEventReport(c: Candidate): boolean {
  const { barredForms, loneBarredForms } = getConfig().ui.edition.lead;
  return c.form === null || !(barredForms.includes(c.form) || (loneBarredForms.includes(c.form) && coverageOf(c) === 0));
}

/** What a story must be to stand at the top of a view, large and with its picture. */
const BIG_STORY_RULES: readonly Rule[] = [
  { key: "newsroom", holds: (c) => c.newsroom },
  { key: "plain", holds: (c) => !c.flagged },
  { key: "steady", holds: (c) => !c.live },
  { key: "event", holds: isEventReport },
  { key: "unwarned", holds: (c) => !c.sensitive },
  { key: "picture", holds: (c) => Boolean(c.lead.imageUrl || c.lead.video?.poster) },
];

/** What it takes to stand there on the overview, at the very least: so it always shows its best. */
const OVERVIEW_RULES: readonly Rule[] = [
  ...BIG_STORY_RULES,
  {
    key: "barred",
    holds: (c) => !isAmong(c.section, getConfig().ui.edition.lead.barredSections),
    saying: () => ({ sections: { sections: sectionsOf(getConfig().ui.edition.lead.barredSections) } }),
  },
];

/** One paper's news of one town is no big story of the whole country. */
const NOT_LOCAL: Rule = { key: "notLocal", holds: (c) => !c.local };

const FRESH: Rule = {
  key: "fresh",
  holds: (c, now) => ageOf([c.lead], now) <= getConfig().ui.edition.lead.maxAgeMs,
  saying: () => ({ age: { span: getConfig().ui.edition.lead.maxAgeMs } }),
};

/** What it takes to lead the page when nobody meets `LEAD_RULES`: whichever section it is from, if that may lead at all. */
const FRESH_RULES: readonly Rule[] = [...OVERVIEW_RULES, FRESH];

/** What a story of the top block must be to lead the page (see `ui.edition.lead`). A rule added here holds, and is shown. */
const LEAD_RULES: readonly Rule[] = [
  ...OVERVIEW_RULES,
  {
    key: "section",
    // What many newsrooms report is a big story, whatever section they put it in, or none.
    holds: (c) => isAmong(c.section, getConfig().ui.edition.lead.eligibleSections) || c.newsrooms >= getConfig().ui.edition.lead.anySectionMinOutlets,
    saying: () => ({ sections: { sections: sectionsOf(getConfig().ui.edition.lead.eligibleSections) }, count: { count: getConfig().ui.edition.lead.anySectionMinOutlets } }),
  },
  NOT_LOCAL,
  FRESH,
];

/** What it takes to be the big story of a section, or of the last block. One with nothing strong is a plain list. */
const SECTION_RULES: readonly Rule[] = [
  ...BIG_STORY_RULES,
  NOT_LOCAL,
  {
    key: "recent",
    holds: (c, now) => ageOf([c.lead], now) <= getConfig().ui.edition.lead.sectionMaxAgeMs,
    saying: () => ({ age: { span: getConfig().ui.edition.lead.sectionMaxAgeMs } }),
  },
  {
    key: "strong",
    holds: (c) => coverageOf(c) > 0 || c.importance >= getConfig().ui.edition.lead.sectionMinImportance,
    saying: () => ({ count: { count: getConfig().ui.edition.lead.clusterMinOutlets }, least: getConfig().ui.edition.lead.sectionMinImportance }),
  },
];

/** What one might expect to be asked, and isn't: said along with the rules. Whoever adds such a rule takes it out here. */
export const NOT_ASKED: readonly string[] = ["undatedArticle"];

/** The big story among `candidates`, or null when none meets `rules`. */
function bigStoryOf(candidates: readonly Candidate[], rules: readonly Rule[], ctx: EditionContext): Candidate | null {
  return candidates.filter((c) => !c.format && c.late === null && rules.every(({ holds }) => holds(c, ctx.now))).sort(byCoverage)[0] ?? null;
}

/**
 * The story that leads the page, and how many could at the step that decided. Fresh goes before
 * everything: if no fresh story meets all conditions, the most important fresh one of any other
 * section that may lead does. Null only if there is none of those either; then the best older one
 * has the big picture (`composeWithReport`), and the page counts as having no lead.
 */
function pickLead(candidates: readonly Candidate[], ctx: EditionContext, trace?: CompositionTrace): { lead: Candidate | null; eligible: number } {
  const able = (rules: readonly Rule[]): Candidate[] => candidates.filter((c) => !c.format && rules.every(({ holds }) => holds(c, ctx.now)));
  const full = able(LEAD_RULES).sort(byCoverage);
  const from = full.length > 0 ? full : able(FRESH_RULES).sort(TOP.order);
  const lead = from[0] ?? null;
  if (trace) trace.lead = { eligible: from.length, why: lead === null ? null : from !== full ? "leadFresh" : coverageOf(lead) > 0 ? "leadCovered" : "lead" };
  return { lead, eligible: from.length };
}

/**
 * The top block: the lead, up to `carryOverMax` unread stories of the previous
 * one that still matter, then greedily the most important story less a penalty
 * for repeating an outlet or section (maximal marginal relevance), within hard
 * caps. A pool that can't fill `minSize` that way relaxes them one by one, in a
 * fixed order; between `minSize` and `size` the block just stays shorter.
 */
function pickBriefing(
  all: readonly Candidate[],
  previous: Edition | null,
  ctx: EditionContext,
  trace?: CompositionTrace,
): { lead: Candidate | null; leadEligible: number; picks: Candidate[]; relaxed: Relaxation[] } {
  const { briefing: knobs, carryOverMax, carryOverRankFactor } = getConfig().ui.edition;
  const plain = all.filter((c) => !c.flagged && !c.format && c.late === null).sort(TOP.order);
  // What no newsroom stands behind is on the overview only if there is too little else.
  const known = plain.filter((c) => c.newsroom);
  const candidates = known.length >= knobs.minSize ? known : plain;
  const { lead, eligible } = pickLead(candidates, ctx, trace);

  const before = new Map(
    (previous?.blocks.find((b) => b.kind === "briefing")?.stories ?? []).flatMap((s) =>
      [s.leadUrl, ...s.memberUrls].map((url) => [url, s.carriedFrom ?? previous!.composedAt] as const),
    ),
  );
  const carriedFrom = (c: Candidate): number | undefined =>
    firstOf(c.members, (m) => before.get(m.canonicalUrl)) ?? undefined;

  const picks: Candidate[] = [];
  const count = (test: (c: Candidate) => boolean): number => picks.filter(test).length;
  const sameOutlet = (c: Candidate): number => count((p) => p.outlet === c.outlet);
  const sameSection = (c: Candidate): number =>
    c.section === null ? 0 : count((p) => p.section === c.section);
  const penalised = (c: Candidate): number =>
    c.importance - knobs.outletPenalty * sameOutlet(c) - knobs.sectionPenalty * sameSection(c);
  const repeats = (c: Candidate): boolean =>
    picks.some(
      (p) => p === c || (ctx.sameStory !== undefined && p.members.some((a) => c.members.some((b) => ctx.sameStory!(a, b)))),
    );

  const caps = { outlet: knobs.perOutletMax, section: knobs.perSectionMax, carried: carryOverMax };
  /** What bars a story from the block as it is so far. */
  const barrier = (c: Candidate): TopBar | null =>
    sameOutlet(c) >= caps.outlet
      ? "outlet"
      : sameSection(c) >= caps.section
        ? "section"
        : carriedFrom(c) !== undefined && count((p) => carriedFrom(p) !== undefined) >= caps.carried
          ? "carried"
          : repeats(c)
            ? "sameStory"
            : null;
  const allowed = (c: Candidate): boolean => barrier(c) === null;
  let relaxedCap: TopStep["relaxed"] = null;
  const pick = (c: Candidate, how: TopStep["how"]): void => {
    trace?.steps.push({ url: c.story.leadUrl, how, value: penalised(c), relaxed: relaxedCap });
    picks.push(c);
  };
  const best = (pool: readonly Candidate[]): Candidate | undefined => {
    let found: Candidate | undefined;
    // `pool` is in importance order, so the first of equals wins.
    for (const c of pool) if (!found || penalised(c) > penalised(found)) found = c;
    return found;
  };
  const fill = (size: number): void => {
    while (picks.length < size) {
      const open = candidates.filter(allowed);
      // Cover the wanted number of sections first; a story is the best of its
      // section either way, so this only rules out never getting there.
      const covered = new Set(picks.map((p) => p.section).filter((s) => s !== null));
      const other = open.filter((c) => c.section !== null && !covered.has(c.section));
      const bySection = covered.size < knobs.minDistinctSections && other.length > 0;
      const next = best(bySection ? other : open);
      if (!next) return;
      pick(next, bySection ? "sections" : "best");
    }
  };

  if (lead) pick(lead, "lead");
  for (const c of candidates.slice(0, carryOverRankFactor * knobs.size)) {
    if (picks.length < knobs.size && carriedFrom(c) !== undefined && allowed(c)) pick(c, "carried");
  }
  fill(knobs.size);
  for (const cap of ["carried", "section", "outlet"] as const) {
    relaxedCap = cap;
    while (picks.length < knobs.minSize && caps[cap] < candidates.length) {
      caps[cap] += 1;
      fill(knobs.minSize);
    }
  }
  if (trace) {
    for (const c of all) {
      if (picks.includes(c)) continue;
      trace.barred.set(c.story.leadUrl, c.flagged ? "plain" : (c.late ?? (c.format ? "single" : candidates.includes(c) ? (barrier(c) ?? "rank") : "newsroom")));
    }
  }

  // Page order: the lead, then by the same rule within the chosen stories.
  const chosen = picks.splice(0).sort(TOP.order);
  if (lead) picks.push(lead);
  while (picks.length < chosen.length) picks.push(best(chosen.filter((c) => !picks.includes(c)))!);

  const relaxed: Relaxation[] = [];
  const report = (cap: Relaxation["cap"], limit: number, actual: number): void => {
    relaxed.push({ cap, limit, actual });
  };
  const outletMost = most(picks, (c) => c.outlet);
  const sectionMost = most(picks, (c) => c.section);
  const carried = count((p) => carriedFrom(p) !== undefined);
  const distinct = new Set(picks.map((p) => p.section).filter((s) => s !== null)).size;
  if (outletMost > knobs.perOutletMax) report("briefing.perOutletMax", knobs.perOutletMax, outletMost);
  if (sectionMost > knobs.perSectionMax) report("briefing.perSectionMax", knobs.perSectionMax, sectionMost);
  if (carried > carryOverMax) report("carryOverMax", carryOverMax, carried);
  if (picks.length > 0 && distinct < knobs.minDistinctSections) {
    report("briefing.minDistinctSections", knobs.minDistinctSections, distinct);
  }

  const marked = picks.map((c) => {
    const from = carriedFrom(c);
    return from === undefined ? c : { ...c, story: { ...c.story, carriedFrom: from } };
  });
  return { lead, leadEligible: eligible, picks: marked, relaxed };
}

/** The most important stories that continue one the user has read, unless they are in the top block. */
function pickFollowUps(all: readonly Candidate[], top: readonly Candidate[], ctx: EditionContext): Candidate[] {
  if (!ctx.followUpOf) return [];
  const taken = new Set(top.map((c) => c.story.leadUrl));
  const found: Candidate[] = [];
  const seen = new Set<string>();
  for (const c of [...all].filter((c) => !c.flagged && c.late === null && !taken.has(c.story.leadUrl)).sort(TOP.order)) {
    if (found.length >= getConfig().ui.edition.continuity.max) break;
    const follows = ctx.followUpOf(c.lead);
    // One line per story read: its newest turn is enough.
    if (follows === null || seen.has(follows)) continue;
    seen.add(follows);
    found.push({ ...c, story: { ...c.story, follows } });
  }
  return found;
}

/** "On your topics": a few stories that hashtags brought, at most `perTagMax` of one, none that is above it already. */
function pickTopics(all: readonly Candidate[], above: readonly Candidate[], ctx: EditionContext, trace?: CompositionTrace): Candidate[] {
  const { max, perTagMax } = getConfig().ui.edition.topics;
  const row: Candidate[] = [];
  const repeats = (c: Candidate): boolean =>
    ctx.sameStory !== undefined && [...above, ...row].some((p) => p.members.some((a) => ctx.sameStory!(a, c.lead)));
  for (const c of all.filter((c) => c.lead.viaTag !== undefined && !c.flagged && c.late === null).sort(BELOW.order)) {
    if (row.length >= max) break;
    if (row.filter((r) => r.lead.viaTag === c.lead.viaTag).length >= perTagMax) continue;
    if (!repeats(c)) row.push(c);
    else trace?.omitted.set(c.story.leadUrl, { why: "tagRepeat" });
  }
  for (const c of trace ? all : []) {
    const url = c.story.leadUrl;
    if (c.lead.viaTag === undefined || row.includes(c) || trace!.omitted.has(url)) continue;
    trace!.omitted.set(url, { why: c.flagged ? "tagFlagged" : c.late !== null ? "tagOld" : "tagLimit" });
  }
  return row;
}

interface Row {
  visible: Candidate[];
  overflow: Candidate[];
  rest: Candidate[];
  /** See `EditionBlock.lead`. */
  lead?: Candidate | null;
}

interface Below {
  sections: { id: SectionId; row: Row }[];
  videos: Row;
  more: Row;
  /** The section of this edition a story stands in, or would if it weren't above it; null: none. */
  homeOf: (c: Candidate) => SectionId | null;
  visible: number;
  /** Most visible stories of one outlet, top block included. */
  outletMost: number;
  /** The big story of a section, or of the last block, is of an outlet that had all its places already. */
  bigStoriesOver: boolean;
}

/**
 * Everything under the top block. The page-wide outlet cap is a budget of
 * visible stories per outlet: its share of a full page (or of the stories there
 * are). If the page comes out shorter than that and one outlet exceeds its
 * share, the budget shrinks — as long as other outlets make up for it.
 */
function layoutBelow(
  all: readonly Candidate[],
  top: readonly Candidate[],
  previous: Edition | null,
  ctx: EditionContext,
): Pick<Below, "sections" | "videos" | "more" | "homeOf"> & { relaxed: Relaxation[] } {
  const { briefing, section, videos, more, outletShareMax, outletMinStories } = getConfig().ui.edition;
  const inTop = new Set(top.map((c) => c.story.leadUrl));
  const rest = all.filter((c) => !inTop.has(c.story.leadUrl)).sort(BELOW.order);
  const outlets = new Set(all.map((c) => c.outlet)).size;
  const share = Math.max(outletShareMax, 1 / Math.max(1, outlets));
  const fullPage = briefing.size + section.max * section.rowSize + videos.size + more.size;

  let budget = Math.max(outletMinStories, Math.floor(share * Math.min(fullPage, all.length)));
  const before = new Set(previous?.blocks.flatMap((b) => b.section ?? []));
  let page = layout(rest, top, before, budget, ctx);
  while (page.outletMost > share * page.visible && budget > outletMinStories) {
    budget -= 1;
    const tighter = layout(rest, top, before, budget, ctx);
    if (tighter.visible < page.visible) {
      budget += 1;
      break;
    }
    page = tighter;
  }

  const relaxed: Relaxation[] = [];
  if (page.outletMost > outletShareMax * page.visible) {
    relaxed.push({ cap: "outletShareMax", limit: outletShareMax, actual: page.outletMost / page.visible });
  }
  const rowMost = Math.max(0, ...page.sections.map((s) => most(s.row.visible, (c) => c.outlet)));
  if (rowMost > section.perOutletMax) {
    relaxed.push({ cap: "section.perOutletMax", limit: section.perOutletMax, actual: rowMost });
  }
  if (page.bigStoriesOver && page.outletMost > budget) relaxed.push({ cap: "section.bigStory", limit: budget, actual: page.outletMost });
  const videoMost = most(page.videos.visible, (c) => c.outlet);
  if (videoMost > videos.perOutletMax) {
    relaxed.push({ cap: "videos.perOutletMax", limit: videos.perOutletMax, actual: videoMost });
  }
  return { sections: page.sections, videos: page.videos, more: page.more, homeOf: page.homeOf, relaxed };
}

/**
 * One pass over the rest of the page with a fixed outlet budget. Each story is
 * claimed once, in this order: top block, videos, sections, more. So a video
 * may be in the top block, and is then not repeated among the videos; and one
 * that doesn't fit the videos block is an ordinary story of its section. What a full section has no
 * room for is its `rest`, and so is what is no news of the day (`Late`): nothing falls off the page, and "More news" holds what belongs to no section of this edition, nothing else.
 * Satire is in none of them but the last, with its label: under a heading that names
 * a country or a subject somebody could take it for news in passing.
 */
function layout(
  rest: readonly Candidate[],
  top: readonly Candidate[],
  before: ReadonlySet<SectionId>,
  budget: number,
  ctx: EditionContext,
): Below {
  const { section: S, videos: V, more: M, restMin } = getConfig().ui.edition;
  const shownPer = new Map<string, number>();
  let visible = 0;
  const show = (c: Candidate): void => {
    shownPer.set(c.outlet, (shownPer.get(c.outlet) ?? 0) + 1);
    visible += 1;
  };
  top.forEach(show);
  const taken = new Set<Candidate>();
  const claim = (row: Row): Row => {
    row.visible.forEach(show);
    [...row.visible, ...row.overflow, ...row.rest].forEach((c) => taken.add(c));
    return row;
  };

  /** The first `size` stories within the budget (`least` whatever it says), at most `perOutlet` of one unless there are fewer than `fill` then; `big` in any case. */
  const pickRow = (ranked: readonly Candidate[], size: number, perOutlet: number, big: Candidate | null, least: number, fill: number): Candidate[] => {
    const row = new Set<Candidate>(big ? [big] : []);
    for (const [limit, upTo] of [[perOutlet, size], [Infinity, fill]] as const) {
      for (const c of ranked) {
        if (row.size >= upTo) break;
        const inRow = [...row].filter((r) => r.outlet === c.outlet).length;
        const onPage = (shownPer.get(c.outlet) ?? 0) + inRow;
        if (!row.has(c) && inRow < limit && onPage < budget) row.add(c);
      }
    }
    for (const c of ranked) if (row.size < least) row.add(c);
    return ranked.filter((c) => row.has(c));
  };
  const rowOf = (
    all: readonly Candidate[],
    { size, shownSize, least = 0, fill = size }: { size: number; shownSize: number; least?: number; fill?: number },
    perOutlet: number,
    big: Candidate | null = null,
  ): Row => {
    // What is no news of the day waits behind the line, unless there is nothing else: a line can't stand alone.
    const today = all.filter((c) => c.late === null);
    const ranked = today.length > 0 ? today : all;
    const row = pickRow(ranked, size, perOutlet, big, least, fill);
    const others = ranked.filter((c) => !row.includes(c));
    // The views show these too. So no outlet takes them all: `perOutlet` more of
    // each, and only a short list is filled up with whatever is left.
    const behind = new Set<Candidate>();
    for (const [limit, upTo] of [[perOutlet, shownSize - size], [Infinity, fill]] as const) {
      for (const c of others) {
        if (behind.size >= upTo) break;
        if ([...behind].filter((b) => b.outlet === c.outlet).length < limit) behind.add(c);
      }
    }
    return { visible: row, overflow: others.filter((c) => behind.has(c)), rest: all.filter((c) => !row.includes(c) && !behind.has(c)) };
  };
  /** A line that hides one story or two is more trouble than they are — but for those that have to wait there. */
  const withoutShortRest = (row: Row): Row => {
    const today = row.rest.filter((c) => c.late === null);
    return today.length < restMin ? { ...row, overflow: [...row.overflow, ...today], rest: row.rest.filter((c) => c.late !== null) } : row;
  };

  // Videos to watch come before articles that happen to embed a clip.
  const playable = rest.filter((c) => c.lead.video && !c.lead.video.loop && !c.sensitive && !c.satire && c.late === null);
  const ranked = [
    ...playable.filter((c) => c.lead.kind === "video"),
    ...playable.filter((c) => c.lead.kind !== "video"),
  ];
  let videos: Row = { visible: [], overflow: [], rest: [] };
  if (ranked.length >= V.minStories) {
    const row = rowOf(ranked, V, V.perOutletMax);
    if (row.visible.length >= V.minStories) videos = claim({ ...row, rest: [] }); // the others are stories of their sections
  }

  const { tabs, homeOf } = settle(rest.filter((c) => !c.satire && !taken.has(c)), before);
  /** An outlet that has all its places already gets one more rather than that there is no picture, or one of a story fewer newsrooms report. */
  const pickBig = (group: readonly Candidate[]): Candidate | null => {
    const best = bigStoryOf(group, SECTION_RULES, ctx);
    const withRoom = bigStoryOf(group.filter((c) => (shownPer.get(c.outlet) ?? 0) < budget), SECTION_RULES, ctx);
    return best && withRoom && coverageOf(withRoom) >= coverageOf(best) ? withRoom : best;
  };
  const sections: Below["sections"] = [];
  let bigStoriesOver = false;
  for (const id of tabs) {
    // The big story is the strongest one, whatever the user likes; the others go by their interests.
    const group = rest.filter((c) => !c.satire && !taken.has(c) && homeOf(c) === id);
    const big = pickBig(group);
    const ranked = big ? [big, ...group.filter((c) => c !== big)] : group;
    // No headed near-empty row, and no section that goes because one outlet has filled its share elsewhere.
    const row = rowOf(ranked, { size: S.rowSize, shownSize: S.shownSize, least: Math.min(S.minStories, S.rowSize) }, S.perOutletMax, big);
    if (big && (shownPer.get(big.outlet) ?? 0) >= budget) bigStoriesOver = true;
    sections.push({ id, row: claim({ ...withoutShortRest(row), lead: big }) });
  }

  const homeless = rest.filter((c) => !taken.has(c));
  const big = pickBig(homeless);
  const tail = big ? [big, ...homeless.filter((c) => c !== big)] : homeless;
  // Every outlet left may be at its budget: one row all the same, or the block would have no beginning. And no more than one is filled up with
  // whatever there is: this list is longer than the others, and on some days most of what is left over comes from one outlet.
  const more: Row = { ...withoutShortRest(rowOf(tail, { ...M, least: S.rowSize, fill: S.rowSize }, M.perOutletMax, big)), lead: big };
  if (big && (shownPer.get(big.outlet) ?? 0) >= budget) bigStoriesOver = true;
  claim(more);
  return { sections, videos, more, homeOf, visible, outletMost: Math.max(0, ...shownPer.values()), bigStoriesOver };
}

/**
 * Which sections an edition has, and which of them each story stands in: the first of its `homes` there is. A
 * subject with too few stories gives them back to what their publishers call them, and those may be
 * what that section lacked. So the narrower subjects go first, and the others are counted again. What waits behind the line from the start
 * (`Late`) counts as well, but only where there are enough others for a row.
 */
function settle(stories: readonly Candidate[], before: ReadonlySet<SectionId>): { tabs: SectionId[]; homeOf: Below["homeOf"] } {
  const { minStories } = getConfig().ui.edition.section;
  const gone = new Set<SectionId>();
  const homeOf = (c: Candidate): SectionId | null => c.homes.find((id) => !gone.has(id)) ?? null;
  for (;;) {
    const count = (of: readonly Candidate[]): Map<SectionId, number> => {
      const sizes = new Map<SectionId, number>();
      for (const c of of) {
        const id = homeOf(c);
        if (id !== null) sizes.set(id, (sizes.get(id) ?? 0) + 1);
      }
      return sizes;
    };
    const today = count(stories.filter((c) => c.late === null));
    const sizes = new Map([...count(stories)].map(([id, n]) => [id, (today.get(id) ?? 0) >= minStories ? n : (today.get(id) ?? 0)]));
    const tabs = sectionsFor(sizes, before);
    const out = [...sizes.keys()].filter((id) => !tabs.includes(id));
    if (out.length === 0) return { tabs, homeOf: (c) => c.homes.find((id) => tabs.includes(id)) ?? null };
    const narrow = out.filter((id) => broaderOf(id) !== id);
    for (const id of narrow.length > 0 ? narrow : out) gone.add(id);
  }
}

/**
 * Which sections an edition has, in the order of the page, by how many stories there are for each. Home, world
 * and the user's region stand as soon as there is a row for them. The subjects follow the news: `subjectMinStories` make one a
 * section, and one that was there before (`before`) stays with `subjectKeepStories`, so that the
 * tabs don't come and go with a single story. Where there are too many the largest stay — but their place is always the
 * same, or nobody would find them again.
 */
export function sectionsFor(sizes: ReadonlyMap<SectionId, number>, before: ReadonlySet<SectionId>): SectionId[] {
  const { max, minStories, subjectMinStories, subjectKeepStories } = getConfig().ui.edition.section;
  const size = (id: SectionId): number => sizes.get(id) ?? 0;
  const places = PLACE_SECTIONS.filter((id) => size(id) >= minStories);
  const subjects = SUBJECT_ROOTS.filter((id) => size(id) >= (before.has(id) ? subjectKeepStories : subjectMinStories))
    // A stable sort: of equals the one that was there before, then the first on the page.
    .sort((a, b) => size(b) - size(a) || Number(before.has(b)) - Number(before.has(a)))
    .slice(0, Math.max(0, max - places.filter((id) => id !== "region").length));
  return [...places, ...SUBJECT_ROOTS.filter((id) => subjects.includes(id))];
}

// ---- small helpers --------------------------------------------------------------

/** The first non-empty answer `of` gives for an item, or null. */
function firstOf<T>(items: readonly NewsItem[], of: (item: NewsItem) => T | null | undefined): T | null {
  for (const item of items) {
    const value = of(item);
    if (value !== null && value !== undefined) return value;
  }
  return null;
}

/** How many candidates share the most common key (null keys don't count). */
function most(candidates: readonly Candidate[], key: (c: Candidate) => string | null): number {
  const counts = tally(candidates.filter((c) => key(c) !== null), (c) => key(c)!);
  return Math.max(0, ...Object.values(counts));
}

function tally(candidates: readonly Candidate[], key: (c: Candidate) => string): Record<string, number> {
  const counts = new Map<string, number>();
  for (const c of candidates) counts.set(key(c), (counts.get(key(c)) ?? 0) + 1);
  return Object.fromEntries([...counts].sort((a, b) => byText(a[0], b[0])));
}

function ascending(hours: readonly number[]): number[] {
  return [...hours].sort((a, b) => a - b);
}
