import type { Engagement, NewsItem } from "../../domain/models.js";
import type { RankingKnobs } from "../../config/settings.js";
import type { BaselineSnapshot } from "../OutletBaselineStore.js";
import type { InterestResponse, TopicScoreFn } from "../../topics/TopicScorer.js";
import { OutletBaseline } from "../OutletBaseline.js";
import { getConfig } from "../../config/Config.js";

/**
 * Pipeline stage 6. Turns engagement + per-topic interest into a bounded,
 * transparent ranking score (see docs/SCORING.md):
 *
 *   E     = favourites + K_BOOST · reblogs
 *   x     = ln(1 + E)                         // tame the heavy tail
 *   z     = (x − μ̂) / σ̂   against the blended outlet baseline (§1)
 *   p     = σ(z) ∈ (0,1)                      // normalized popularity
 *   score = (p + BETA · boost01) · gate       // boost01, gate ∈ [0,1] (§3–4)
 *
 * `p` is bounded to (0,1), the boost adds at most `BETA`, and the gate only
 * suppresses, so `score ∈ [0, 1+BETA]` — interest can promote or hide an item
 * but never runs away. The interest channels come from `TopicScorer`.
 */
export class Ranker {
  constructor(private readonly knobs: RankingKnobs) {}

  engagementScore(engagement: Engagement): number {
    return engagement.favourites + this.knobs.K_BOOST * engagement.reblogs;
  }

  /** The value folded into (and compared against) the baseline: log-engagement. */
  logEngagement(engagement: Engagement): number {
    return Math.log1p(this.engagementScore(engagement));
  }

  /**
   * Normalized popularity `p ∈ (0,1)`, a blend of two log-engagement z-scores
   * (§1):
   *
   *   p_rel = σ(z vs the outlet's own baseline, shrunk toward the pool)  — "unusual for this outlet"
   *   p_abs = σ(z vs the pooled all-outlets baseline)                    — raw virality, outlet-agnostic
   *   p     = (1 − W_ABS)·p_rel + W_ABS·p_abs
   *
   * `p_rel` alone lets a modest post from a normally-quiet outlet outrank a viral
   * post from an always-loud one; `W_ABS` mixes in absolute popularity so a
   * genuinely viral item keeps a floor and isn't buried. Both z-scores share the
   * `SIGMA_MIN` variance floor. With no data anywhere, popularity is neutral
   * (0.5) so ordering defers to interest until a baseline forms.
   *
   * An outlet's own baseline has its full say only from `BASELINE_MIN` posts on; until
   * then the absolute term makes up for it. And a story nobody has reacted to is as
   * popular as every other such story: that an outlet is usually louder, or has never
   * been seen, tells nothing about it.
   */
  popularity(snapshot: BaselineSnapshot, domain: string, engagement: Engagement): number {
    const outlet = snapshot.outlet(domain);
    const pooled = snapshot.pooled();
    if (outlet.count === 0 && pooled.count === 0) return 0.5;
    const x = this.logEngagement(engagement);
    const rel = OutletBaseline.blend(
      outlet,
      pooled,
      this.knobs.SHRINKAGE_K,
      this.knobs.SIGMA_MIN,
    );
    const pRel = sigmoid((x - rel.mean) / rel.sd);
    // Absolute term: z against the pooled baseline only (ignores outlet history).
    const absSd = Math.max(Math.sqrt(Math.max(pooled.variance, 0)), this.knobs.SIGMA_MIN);
    const pAbs = sigmoid((x - pooled.mean) / absSd);
    if (x === 0) return pAbs;
    const own = (1 - this.knobs.W_ABS) * Math.min(1, outlet.count / this.knobs.BASELINE_MIN);
    return own * pRel + (1 - own) * pAbs;
  }

  /**
   * Compute the final `score` and the display channels for an item and write
   * them in place. `score = (p + BETA·boost01)·gate`; `interestSignal` and
   * `gatingTopic` are the ranker's combined interest read-out for the story (§7).
   */
  applyScore(item: NewsItem, interest: TopicScoreFn): void {
    const r = interest(item.topics);
    // A stranger's few favourites don't measure the story: neither for nor against it.
    const { neutralPopularity, maxScore } = getConfig().hashtagFollow.gate;
    if (item.viaTag) item.popularity = neutralPopularity;
    item.score = (item.popularity + this.knobs.BETA * r.boost01) * r.gate;
    if (item.viaTag) item.score = Math.min(item.score, maxScore);
    item.interestSignal = r.signal;
    item.gatingTopic = r.gatingTopic;
  }

  /** Whether an item's gate has decayed past the hide threshold (§4). */
  isHidden(item: Pick<NewsItem, "interestSignal">): boolean {
    return isHiddenSignal(item.interestSignal, this.knobs.GATE_HIDE_EPS);
  }
}

/** Convex boost from an interest response — kept alongside the ranking math. */
export function boostFrom(r: InterestResponse, beta: number): number {
  return beta * r.boost01;
}

/**
 * A gate below `eps` means "hidden": since a suppressed item's `signal` is
 * `gate − 1`, the item is hidden when `signal < eps − 1`. Positive (boosted)
 * signals are never hidden.
 */
export function isHiddenSignal(signal: number, eps: number): boolean {
  return signal < eps - 1;
}

/** Read the hide threshold from live config (for callers without a `Ranker`). */
export function isHidden(item: Pick<NewsItem, "interestSignal">): boolean {
  return isHiddenSignal(item.interestSignal, getConfig().ranking.GATE_HIDE_EPS);
}

/**
 * The pool's ordering comparator: by `score` descending, ties broken by recency
 * (newer first). A deterministic tie-break keeps a cold-start pool (every `p` at
 * 0.5, no interest yet) from reshuffling between refreshes (docs/SCORING.md §0).
 */
export function byRank(a: NewsItem, b: NewsItem): number {
  if (b.score !== a.score) return b.score - a.score;
  return b.sourcePostCreatedAt.localeCompare(a.sourcePostCreatedAt);
}

/** Logistic squashing function, mapping any real to (0,1). */
function sigmoid(z: number): number {
  return 1 / (1 + Math.exp(-z));
}
