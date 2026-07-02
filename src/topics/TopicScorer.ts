import type { TopicHierarchy } from "./TopicHierarchy.js";
import type { CooccurrenceStore } from "./CooccurrenceStore.js";
import type { TopicId, TopicTree } from "../domain/taxonomy.js";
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

/** A resolved, synchronous interest-response function over an item's topics. */
export type TopicScoreFn = (topics: TopicId[]) => InterestResponse;

/**
 * Turns a user's per-topic affinity `a ∈ [−1,1]` into the interest channels the
 * `Ranker` folds into `score = (p + β·boost01)·gate`. The two channels are
 * deliberately asymmetric (docs/SCORING.md §3–4):
 *
 *   - **boost** — a specificity-weighted **max** over the *positive* affinities:
 *     `posAgg = max_t (idf(t)/IDF_MAX)·max(0,a_t)`, then `boost01 = posAgg^γ`.
 *     idf-weighting damps a loved *broad* root (anti-takeover); the max (not a
 *     mean) makes a loved niche tag immune to dilution by a page's stuffed
 *     neutral keywords.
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
    private readonly hierarchy: TopicHierarchy,
    private readonly cooccurrence: CooccurrenceStore,
  ) {}

  /**
   * Load the tree + idf basis once and return a synchronous scorer. The Ranker
   * scores many items per run, so it reads the storage-backed state a single
   * time rather than per item.
   */
  async snapshot(): Promise<TopicScoreFn> {
    const tree = await this.hierarchy.current();
    const { n, df } = await this.cooccurrence.snapshot();
    const total = Math.max(n, 1);
    const { neutral } = getConfig().ui.interests;
    const { CONVEXITY } = getConfig().ranking;
    const { MIN_TAG_DF } = getConfig().topics;
    const idfMax = Math.log(total / Math.max(1, MIN_TAG_DF));
    return (topics: TopicId[]) =>
      interestResponse(topics, tree, df, total, neutral, CONVEXITY, idfMax);
  }

  /** The interest response for one item's topics. Convenience over `snapshot`. */
  async score(topics: TopicId[]): Promise<InterestResponse> {
    return (await this.snapshot())(topics);
  }
}

function interestResponse(
  topics: TopicId[],
  tree: TopicTree,
  df: Record<TopicId, number>,
  total: number,
  neutral: number,
  convexity: number,
  idfMax: number,
): InterestResponse {
  const affinity = (id: TopicId): number => tree[id]?.interest ?? neutral;

  let posAgg = 0; // strongest specificity-weighted love
  let worst = 0; // most-negative effective affinity (0 = nothing disliked)
  let gatingTopic: TopicId | null = null;

  for (const t of new Set(topics)) {
    // Boost: specificity weight × positive affinity (unknown tags carry none).
    const d = df[t] ?? tree[t]?.df ?? 0;
    if (d > 0 && idfMax > 0) {
      const idf = Math.max(0, Math.log(total / d));
      const w = Math.min(1, idf / idfMax);
      const contrib = w * Math.max(0, affinity(t));
      if (contrib > posAgg) posAgg = contrib;
    }

    // Gate: the item topic's effective affinity = min of itself and its
    // ancestors, so a hidden root suppresses items tagged only with its child.
    let eff = affinity(t);
    let effId = t;
    for (const ancestor of ancestorAffinities(tree, t)) {
      if (ancestor.a < eff) {
        eff = ancestor.a;
        effId = ancestor.id;
      }
    }
    if (eff < worst) {
      worst = eff;
      gatingTopic = effId;
    }
  }

  const boost01 = Math.pow(posAgg, convexity);
  const gate = 1 + Math.min(0, worst);
  const signal = gate < 1 ? gate - 1 : boost01;
  return { boost01, gate, signal, gatingTopic };
}

/** Affinities of a topic's ancestors (walking `parents[0]` up to a root). */
function* ancestorAffinities(
  tree: TopicTree,
  id: TopicId,
): Generator<{ id: TopicId; a: number }> {
  const seen = new Set<TopicId>([id]);
  let parent = tree[id]?.parents[0];
  while (parent && !seen.has(parent) && tree[parent]) {
    seen.add(parent);
    yield { id: parent, a: tree[parent]!.interest };
    parent = tree[parent]!.parents[0];
  }
}
