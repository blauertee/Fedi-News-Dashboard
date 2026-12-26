import type { HashtagFollowConfig } from "../config/hashtagConfig.js";
import { evidenceGaps, type EvidenceGap, type EvidenceModel, type TopicEvidence } from "./evidence.js";
import { broadReasons, type BroadReason, type PoolView } from "./specificity.js";
import type { TopicView } from "./topicSource.js";
import type { Supply, SupplyReason } from "./supply.js";
import type { HashtagState, LeaveReason, ManagedTag, TagReason } from "./state.js";
import { atOnce, type Steps } from "../util/breath.js";

/**
 * Which tag to follow next and which to give up (docs/HASHTAG-FOLLOW.md). Pure:
 * everything known goes in, a decision with machine-readable reasons comes out.
 * The order is cheapest first — evidence and the user's own pool cost nothing;
 * only what passes both is looked up on the server (`HashtagController`).
 *
 *     screen → (ask the server) → admit → plan
 *     review → plan
 */

const DAY_MS = 24 * 60 * 60 * 1000;

export type StateReason =
  | "disliked"
  | "never"
  | "coolingDown"
  | "alreadyManaged"
  | "alreadyFollowed"
  | "covered"
  | "narrowerExists"
  | "pageShare";

export type Reason = EvidenceGap | BroadReason | SupplyReason | StateReason;

export interface Candidate {
  /** The key of the topic's hashtag. */
  tag: string;
  /** Null where it isn't weighed, which is the long part: the tag itself is out of the question, or plainly nothing special. */
  evidence: TopicEvidence | null;
  /** Set to the highest level by hand: the user said so, nothing has to be inferred. */
  explicit: boolean;
  /**
   * `probe`: worth asking the server about. `hold`: only time is missing.
   * `reject`: something about the tag itself speaks against it.
   */
  verdict: "probe" | "hold" | "reject";
  reasons: Reason[];
  /** Order of asking. */
  priority: number;
}

export interface DecisionInput {
  now: number;
  model: EvidenceModel;
  topics: TopicView;
  pool: PoolView;
  state: HashtagState;
  config: HashtagFollowConfig;
}

/** Judge every topic by the user's behaviour and their own pool. Best first. */
export function screen(input: DecisionInput): Candidate[] {
  return atOnce(screening(input));
}

/** The same, topic by topic: with a full diary it takes a slow computer a while. */
export function* screening(input: DecisionInput): Steps<Candidate[]> {
  const { model, topics, config, state, now, pool } = input;
  const explicit = new Set([...topics].filter(([, t]) => t.explicit).map(([key]) => key));
  const managed = new Set(state.tags.map((t) => t.tag));
  const tags = new Set([...model.tags(), ...explicit]);
  const out: Candidate[] = [];
  for (const tag of tags) {
    const asked = explicit.has(tag);
    if (!asked && model.openedWith(tag) < config.evidence.minOpened) continue; // not worth a line
    const own: StateReason[] = [];
    if (topics.get(tag)?.disliked) own.push("disliked");
    if (state.never.includes(tag)) own.push("never");
    if ((state.cooldown[tag] ?? 0) > now) own.push("coolingDown");
    if (managed.has(tag)) own.push("alreadyManaged");
    if (state.manual.includes(tag)) own.push("alreadyFollowed");
    if (isCovered(tag, managed, input)) own.push("covered");
    const reasons: Reason[] = [...own, ...broadReasons(tag, pool, config.specificity)];
    const waiting = reasons.every((r) => WAITING.has(r));
    const ordinary = waiting && !asked && !model.mayExceedUsual(tag);
    if (ordinary) reasons.push("notMoreThanUsual");
    const evidence = waiting && !ordinary ? model.assess(tag) : null;
    if (evidence && !asked) reasons.push(...evidenceGaps(evidence, model, config.evidence));
    out.push({
      tag,
      evidence,
      explicit: asked,
      verdict: reasons.length === 0 ? "probe" : waiting ? "hold" : "reject",
      reasons,
      // Explicit wishes first; then the surer interest, rarer tags ahead.
      priority: (asked ? 1e6 : 0) + (evidence?.liftLow ?? 0) * Math.log((pool.n + 1) / (dfOf(tag, input) + 1)),
    });
    yield;
  }
  out.sort((a, b) => b.priority - a.priority || (a.tag < b.tag ? -1 : 1));
  return preferNarrow(out, input);
}

const dfOf = (tag: string, input: DecisionInput): number => input.pool.topics.get(tag)?.df ?? 0;

const WAITING: ReadonlySet<Reason> = new Set<Reason>([
  "userUnknown",
  "fewStories",
  "notSustained",
  "oneOutlet",
  "notMoreThanUsual",
  "couldBeChance",
  "coolingDown",
  "smallPool",
  "rareInPool",
  "noHashtag",
  "narrowerExists",
]);

/** Never an ancestor and its descendant: of two passing tags on the same stories the narrower stays. */
function preferNarrow(candidates: Candidate[], input: DecisionInput): Candidate[] {
  const passing = candidates.filter((c) => c.verdict === "probe");
  for (const wide of passing) {
    const narrower = passing.some(
      (c) =>
        c !== wide &&
        dfOf(c.tag, input) < dfOf(wide.tag, input) &&
        (input.topics.get(c.tag)?.above.has(wide.tag) || isCompound(c.tag, wide.tag, input)),
    );
    if (narrower) {
      wide.verdict = "hold";
      wide.reasons.push("narrowerExists");
    }
  }
  return candidates;
}

/** Mostly the stories of a tag that is followed already, or above / below one in the tree. */
function isCovered(tag: string, managed: ReadonlySet<string>, input: DecisionInput): boolean {
  if (managed.size === 0 || managed.has(tag)) return false;
  if (input.model.overlap(tag, managed) >= input.config.control.maxOverlap) return true;
  return [...managed].some(
    (m) =>
      isCompound(m, tag, input) ||
      isCompound(tag, m, input) ||
      input.topics.get(tag)?.above.has(m) ||
      input.topics.get(m)?.above.has(tag),
  );
}

/** Whether `narrow` is a word built on `wide` (`klimawandel` on `klima`), in any of their names. */
function isCompound(narrow: string, wide: string, { pool, config }: DecisionInput): boolean {
  const names = (tag: string): readonly string[] => pool.topics.get(tag)?.names ?? [tag];
  return names(wide)
    .filter((w) => w.length >= config.specificity.umbrellaMinLength)
    .some((w) => names(narrow).some((n) => n !== w && (n.startsWith(w) || n.endsWith(w))));
}

export interface Admission {
  candidate: Candidate;
  supply: Supply;
  admitted: boolean;
  reasons: Reason[];
  /** Stories a day the user can be expected to open because of the tag (pessimistic). */
  value: number;
}

/** The last word on a candidate, now that the server said what the tag carries. */
export function admit(candidate: Candidate, supply: Supply, input: DecisionInput & { poolPerDay: number }): Admission {
  const reasons: Reason[] = [...supply.reasons];
  const planned = input.state.tags.reduce((sum, t) => sum + t.storiesPerDay, 0) + supply.storiesPerDay;
  if (planned > input.config.control.maxPageShare * input.poolPerDay) reasons.push("pageShare");
  return {
    candidate,
    supply,
    admitted: reasons.length === 0,
    reasons,
    value: supply.storiesPerDay * (candidate.evidence?.openRateLow ?? 0),
  };
}

export interface Review {
  tag: ManagedTag;
  leave: LeaveReason | null;
  /** The new count of consecutive weak evaluations. */
  weak: number;
  /** Stories a day the user opened through it, by what was seen (for replacement). */
  value: number;
}

/** What the gate counted for a tag, per day. */
export interface Delivery {
  days: number;
  rawPerDay: number;
  /** Days since a story last came through, or since the tag was followed. */
  silentDays: number;
}

/**
 * Does a followed tag still earn its place? Getting in takes 95 % certainty of at
 * least double the usual interest; staying only takes not being clearly
 * ordinary, and leaving needs `weakEvaluations` such findings in a row. That gap
 * is what keeps tags from flickering. The question is whether the user *still* cares, so
 * only the last `judgeMs` count (or the last `minShownToJudge` stories, for somebody
 * who sees few): the many stories read at first must not keep a tag for months after the interest
 * has gone.
 */
export function review(tag: ManagedTag, delivery: Delivery, input: DecisionInput): Review {
  const { control } = input.config;
  const age = input.now - tag.since;
  const since = Math.max(tag.since, Math.min(input.now - control.judgeMs, input.model.shownSince(tag.tag, control.minShownToJudge)));
  const evidence = input.model.assess(tag.tag, since);
  const value = tag.storiesPerDay * evidence.openRateLow;
  const done = (leave: LeaveReason | null, weak = 0): Review => ({ tag, leave, weak, value });

  if (input.topics.get(tag.tag)?.disliked) return done("hidden");
  if (delivery.days >= control.minFloodDays && delivery.rawPerDay > control.floodRawPerDay) return done("flood");
  if ((tag.protectedUntil ?? 0) > input.now || age < control.probationMs) return done(null);
  if (delivery.silentDays * DAY_MS >= control.silentMs) return done("silent");
  if (evidence.shown < control.minShownToJudge) return done(null, tag.weak);
  const stillLiked = input.model.chanceAbove(tag.tag, control.keepLift, since) >= control.keepChance;
  if (stillLiked) return done(null);
  return tag.weak + 1 >= control.weakEvaluations ? done("faded", tag.weak + 1) : done(null, tag.weak + 1);
}

export type Change =
  | { type: "unfollow"; tag: ManagedTag; why: LeaveReason }
  | { type: "follow"; admission: Admission }
  | null;

/**
 * At most one change per evaluation, giving up before taking on. A full set takes
 * a newcomer only if it is worth `replaceFactor` times the weakest one — which
 * then leaves now, and the newcomer has its turn in a later evaluation.
 */
export function plan(reviews: readonly Review[], admissions: readonly Admission[], input: DecisionInput): Change {
  const { control, evaluation } = input.config;
  const leaving = reviews.find((r) => r.leave !== null);
  if (leaving) return { type: "unfollow", tag: leaving.tag, why: leaving.leave! };
  const best = admissions.filter((a) => a.admitted).sort((a, b) => rank(b) - rank(a))[0];
  if (!best || input.now - input.state.lastFollowAt < evaluation.minFollowGapMs) return null;
  if (input.state.tags.length < control.maxTags) return { type: "follow", admission: best };
  const weakest = reviews
    .filter((r) => input.now - r.tag.since >= control.probationMs && (r.tag.protectedUntil ?? 0) <= input.now)
    .sort((a, b) => a.value - b.value)[0];
  if (weakest && best.value >= control.replaceFactor * weakest.value) {
    return { type: "unfollow", tag: weakest.tag, why: "replaced" };
  }
  return null;
}

const rank = (a: Admission): number => (a.candidate.explicit ? 1e6 : 0) + a.value;

export function reasonOf(c: Candidate): TagReason {
  const { shown, opened, spanMs } = c.evidence!; // only what passed is followed
  return { shown, opened, days: Math.max(1, Math.round(spanMs / DAY_MS)), ...(c.explicit ? { explicit: true } : {}) };
}
