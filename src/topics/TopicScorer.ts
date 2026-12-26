import type { TopicHierarchy } from "./TopicHierarchy.js";
import type { CooccurrenceStore } from "./CooccurrenceStore.js";
import type { TopicId, TopicTree } from "../domain/taxonomy.js";
import type { TopicLinker } from "./TopicLinker.js";
import { getConfig } from "../config/Config.js";

/** The two interest channels + display read-out for one item's topics. */
export interface InterestResponse {
  /** Positive-interest boost, convex and specificity-weighted, ∈ [0,1] (pre-β). */
  boost01: number;
  /** Multiplicative hide gate ∈ [0,1]; `gate → 0` is an effective hide. */
  gate: number;
  /** Combined display signal ∈ [−1,1]: `gate<1 ? gate−1 : boost01`. */
  signal: number;
  /** Topic driving a negative signal (effective-affinity argmin), or null. */
  gatingTopic: TopicId | null;
}

/** What one topic contributes (docs/SCORING.md §3–4), for whoever wants to show it (explain/). */
export interface TopicTerm {
  /** As it was scored: a topic's name of today. */
  id: TopicId;
  affinity: number;
  /** Stories it was seen on. */
  df: number;
  specificity: number;
  support: number;
  /** `specificity · support · affinity^γ`; 0 unless it is liked and seen often enough. The highest is the boost. */
  contribution: number;
  /** For hiding: the lowest affinity among it and what it belongs to, and whose that is. */
  effective: number;
  effectiveOf: TopicId;
}

/** A resolved, synchronous interest-response function over an item's topics. `terms` collects what it is made of. */
export type TopicScoreFn = (topics: TopicId[], terms?: TopicTerm[]) => InterestResponse;

/**
 * Turns a user's per-topic affinity `a ∈ [−1,1]` into the interest channels the
 * `Ranker` folds into `score = (p + β·boost01)·gate`. The two channels are
 * deliberately asymmetric (docs/SCORING.md §3–4):
 *
 *   - **boost** — a **max** over the *positive* affinities of topics that clear
 *     the vocabulary floor, each weighted by `w(t) = specificity × confidence`:
 *     `boost01 = max_t w(t)·max(0,a_t)^γ`.
 *     *Specificity* (`idf(t)` capped at the `SPECIFICITY_REF` rarity) damps a
 *     loved *broad* root — anti-takeover. *Confidence* (`df/(df+SUPPORT_K)`)
 *     damps an *under-attested* tag, so a one-off keyword scraped off a single
 *     page can't outrank the subject the user actually reads: together the
 *     weight is an inverted-U peaking at genuinely attested niche topics.
 *     Taking the max (not a mean) keeps a loved topic immune to dilution by a
 *     page's stuffed neutral keywords; applying γ to the *affinity* (not to the
 *     weighted product) keeps a well-learned interest visible in the score.
 *   - **gate** — driven by the single most-disliked *effective* affinity, where
 *     `a_eff(t) = min(a_t, min over ancestors a)` so hiding a root hides its
 *     whole subtree. The gate ignores idf: any topic, broad or niche, can pull
 *     the score to zero.
 *
 * Affinities live in the portable PROFILE tier (`TopicStore`); they are updated
 * by `InterestLearner` (opens / dismissals) and the Interests dialog.
 */
export class TopicScorer {
  constructor(
    private readonly hierarchy: Pick<TopicHierarchy, "current"> & Partial<Pick<TopicHierarchy, "linker">>,
    private readonly cooccurrence: CooccurrenceStore,
  ) {}

  /**
   * Load the tree + idf basis once and return a synchronous scorer. The Ranker
   * scores many items per run, so it reads the storage-backed state a single
   * time rather than per item.
   *
   * `only`: the scorer is asked about these topics and no others. Then the topic
   * dictionary is read only if it can change a score, which it mostly can't — an edition
   * made while a new tab opens should not wait for it.
   */
  async snapshot(only?: Iterable<TopicId>): Promise<TopicScoreFn> {
    const tree = await this.hierarchy.current();
    const { n, df: counted } = await this.cooccurrence.snapshot();
    const df = { ...counted }; // the counts go on during a run, its scores don't
    const linker = only && !needsDictionary(only, tree, df) ? undefined : await this.hierarchy.linker?.();
    // A story kept from before a topic was understood still names it the old way.
    const current = (id: TopicId): TopicId => (tree[id] || df[id] || !linker ? id : linker.relink(id));
    const total = Math.max(n, 1);
    const { neutral } = getConfig().ui.interests;
    const { CONVEXITY, SPECIFICITY_REF, SPECIFICITY_EXP, SUPPORT_K } = getConfig().ranking;
    const { MIN_TAG_DF } = getConfig().topics;
    // idf at which a topic counts as fully specific (SPECIFICITY_REF of the corpus).
    const refIdf = Math.log(1 / Math.min(0.999, Math.max(1e-6, SPECIFICITY_REF)));
    return (topics: TopicId[], terms?: TopicTerm[]) =>
      interestResponse(topics.map(current), tree, df, total, neutral, linker, {
        convexity: CONVEXITY,
        refIdf,
        specExp: SPECIFICITY_EXP,
        supportK: SUPPORT_K,
        minTagDf: MIN_TAG_DF,
      }, terms);
  }

  /** The interest response for one item's topics. Convenience over `snapshot`. */
  async score(topics: TopicId[]): Promise<InterestResponse> {
    return (await this.snapshot())(topics);
  }
}

/**
 * Whether the dictionary can make a difference to the scores of these topics: it says what
 * belongs under a topic that was turned down, and what a topic nobody counts under that
 * name is called now — which matters once there is any interest at all.
 */
function needsDictionary(topics: Iterable<TopicId>, tree: TopicTree, df: Record<TopicId, number>): boolean {
  const interests = Object.values(tree).map((n) => n.interest);
  if (interests.some((a) => a < 0)) return true;
  if (interests.every((a) => a === 0)) return false;
  for (const id of topics) if (!tree[id] && !df[id]) return true;
  return false;
}

interface ResponseKnobs {
  convexity: number;
  refIdf: number;
  specExp: number;
  supportK: number;
  minTagDf: number;
}

function interestResponse(
  topics: TopicId[],
  tree: TopicTree,
  df: Record<TopicId, number>,
  total: number,
  neutral: number,
  linker: TopicLinker | undefined,
  knobs: ResponseKnobs,
  terms?: TopicTerm[],
): InterestResponse {
  const affinity = (id: TopicId): number => tree[id]?.interest ?? neutral;
  const weigh = (d: number): { specificity: number; support: number } => ({
    specificity: Math.pow(Math.min(1, Math.max(0, Math.log(total / d)) / knobs.refIdf), knobs.specExp),
    support: d / (d + knobs.supportK),
  });

  let posAgg = 0; // strongest weighted love
  let worst = 0; // most-negative effective affinity (0 = nothing disliked)
  let gatingTopic: TopicId | null = null;

  for (const t of new Set(topics)) {
    // Boost: only topics that clear the vocabulary floor (the documented noise
    // floor — a tag seen once or twice is not evidence of an interest), weighted
    // by specificity × support-confidence, times the convex affinity.
    const d = df[t] ?? tree[t]?.df ?? 0;
    const a = affinity(t);
    let contribution = 0;
    if (a > 0 && d >= knobs.minTagDf && knobs.refIdf > 0) {
      const { specificity, support } = weigh(d);
      contribution = specificity * support * Math.pow(a, knobs.convexity);
      if (contribution > posAgg) posAgg = contribution;
    }

    // Gate: the item topic's effective affinity = min of itself and its
    // ancestors, so a hidden root suppresses items tagged only with its child.
    // Deliberately NOT df-gated: hiding must work for any topic the user turned
    // down, however rare (§4).
    let eff = a;
    let effId = t;
    for (const ancestor of ancestorAffinities(tree, t, linker)) {
      if (ancestor.a < eff) {
        eff = ancestor.a;
        effId = ancestor.id;
      }
    }
    if (eff < worst) {
      worst = eff;
      gatingTopic = effId;
    }
    if (terms) {
      const known = d > 0 && knobs.refIdf > 0 ? weigh(d) : { specificity: 0, support: 0 };
      terms.push({ id: t, affinity: a, df: d, ...known, contribution, effective: eff, effectiveOf: effId });
    }
  }

  const boost01 = posAgg; // convexity already applied per-topic, to the affinity
  const gate = 1 + Math.min(0, worst);
  const signal = gate < 1 ? gate - 1 : boost01;
  return { boost01, gate, signal, gatingTopic };
}

/**
 * Affinities of a topic's ancestors, up to a root. The tree holds only topics in
 * use; for a rarer one the dictionary knows where it belongs, so hiding "Sport"
 * also covers an athlete mentioned for the first time.
 */
function* ancestorAffinities(
  tree: TopicTree,
  id: TopicId,
  linker: TopicLinker | undefined,
): Generator<{ id: TopicId; a: number }> {
  const above = (of: TopicId): TopicId | null | undefined => tree[of]?.parents[0] ?? linker?.entity(of)?.parent;
  const seen = new Set<TopicId>([id]);
  for (let up = above(id); up && !seen.has(up); up = above(up)) {
    seen.add(up);
    if (tree[up]) yield { id: up, a: tree[up]!.interest };
  }
}
