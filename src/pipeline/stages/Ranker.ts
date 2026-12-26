import type { Engagement, NewsItem } from "../../domain/models.js";
import type { RankingKnobs } from "../../config/settings.js";
import type { BaselineSnapshot } from "../OutletBaselineStore.js";
import type { InterestResponse, TopicScoreFn } from "../../topics/TopicScorer.js";
import { breakdown, type Breakdown, type Remark, type Said, type Saying, type Term } from "../../domain/terms.js";
import { reactionsOf, type Reactions } from "../sharers.js";
import { OutletBaseline } from "../OutletBaseline.js";
import { getConfig } from "../../config/Config.js";

/** What popularity is held against (`BaselineSnapshot`). */
export type Baselines = Pick<BaselineSnapshot, "outlet" | "pooled">;
type InterestAnswer = Pick<InterestResponse, "boost01" | "gate"> & Partial<Pick<InterestResponse, "gatingTopic">>;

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

  engagementScore(engagement: Reactions): number {
    return this.engagementTerms(engagement).value;
  }

  /** What a story's reactions count for: the points `E`. The boost that brought it here is taken off (`reactionsOf`). */
  engagementTerms(engagement: Reactions): Breakdown {
    const { K_BOOST } = this.knobs;
    const { delivering = 0 } = engagement;
    return breakdown([
      { key: "favourites", op: "start", value: engagement.favourites, shown: { count: engagement.favourites } },
      { key: "boosts", op: "add", value: K_BOOST * engagement.reblogs, shown: { count: K_BOOST * engagement.reblogs }, with: { weight: { count: K_BOOST }, boosts: { count: engagement.reblogs } } },
      ...(delivering > 0 ? [{ key: "delivering", op: "add" as const, value: -K_BOOST * delivering, shown: { count: -K_BOOST * delivering } }] : []),
    ]);
  }

  /** The value folded into (and compared against) the baseline: log-engagement. */
  logEngagement(engagement: Reactions): number {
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
  popularity(snapshot: Baselines, domain: string, engagement: Reactions): number {
    return this.popularityTerms(snapshot, domain, engagement).value;
  }

  /** `popularity` as its terms (`p` is their total), after the figures they rest on. */
  popularityTerms(snapshot: Baselines, domain: string, engagement: Reactions): Breakdown {
    const outlet = snapshot.outlet(domain);
    const pooled = snapshot.pooled();
    if (outlet.count === 0 && pooled.count === 0) return breakdown([{ key: "nothingToCompare", op: "start", value: 0.5 }]);
    const { SHRINKAGE_K: k, SIGMA_MIN, W_ABS, BASELINE_MIN } = this.knobs;
    const x = this.logEngagement(engagement);
    const usual = OutletBaseline.blend(outlet, pooled, k, SIGMA_MIN);
    const rel = sigmoid((x - usual.mean) / usual.sd);
    // Absolute term: z against the pooled baseline only (ignores outlet history).
    const absSd = Math.max(Math.sqrt(Math.max(pooled.variance, 0)), SIGMA_MIN);
    const abs = sigmoid((x - pooled.mean) / absSd);
    const info = (key: string, value: number, shown: Said, saying: Saying): Term => ({ key, op: "info", value, shown, with: saying });
    const points = info("points", x, { points: Math.expm1(x) }, { log: x });
    const usualForAll = info("usualForAll", pooled.mean, { points: Math.expm1(pooled.mean) }, { count: { count: pooled.count }, mean: pooled.mean, sd: Math.sqrt(pooled.variance) });
    if (x === 0) return breakdown([points, usualForAll, { key: "noReactions", op: "start", value: abs }]);
    const own = outlet.count / Math.max(1, outlet.count + k);
    // The outlet's own yardstick has its full say only once there are posts enough for one.
    const w = (1 - Math.max(0, W_ABS)) * Math.min(1, outlet.count / BASELINE_MIN);
    return breakdown([
      points,
      info("usualForOutlet", outlet.mean, outlet.count > 0 ? { points: Math.expm1(outlet.mean) } : "–", { count: { count: outlet.count }, mean: outlet.mean, sd: Math.sqrt(outlet.variance) }),
      usualForAll,
      info("ownShare", own, { share: own }, { count: { count: outlet.count }, others: { count: k }, rest: { share: 1 - own } }),
      info("comparedWith", usual.mean, { points: Math.expm1(usual.mean) }, { mean: usual.mean, sd: usual.sd }),
      { key: "againstOutlet", op: "start", value: w * rel, with: { share: { share: w }, value: rel } },
      ...(w < 1 ? [{ key: "againstAll", op: "add" as const, value: (1 - w) * abs, with: { share: { share: 1 - w }, value: abs } }] : []),
    ]);
  }

  /** What an item's popularity came from, with what there is to say about it; only for showing it. */
  explainPopularity(item: Pick<NewsItem, "outletDomain" | "engagement" | "sharers" | "popularity" | "viaTag">, snapshot: Baselines): Breakdown & { remarks: Remark[] } {
    if (item.viaTag) return { ...breakdown([{ key: "strangers", op: "start", value: getConfig().hashtagFollow.gate.neutralPopularity }]), remarks: [] };
    const made = this.popularityTerms(snapshot, item.outletDomain, reactionsOf(item));
    const { count } = snapshot.outlet(item.outletDomain);
    const rel = made.terms.find((t) => t.key === "againstOutlet")?.with?.["value"];
    const { usualFrom, usualTo } = getConfig().explain;
    return {
      ...made,
      remarks: [
        ...(typeof rel === "number" ? [{ key: rel < usualFrom ? "lessThanUsual" : rel > usualTo ? "moreThanUsual" : "asUsual" }] : []),
        // Fewer posts of its own than all together count for: it is judged by the others' more than by itself.
        ...(typeof rel === "number" && count < this.knobs.SHRINKAGE_K ? [{ key: "fewPosts", with: { count: { count }, others: { count: this.knobs.SHRINKAGE_K } } }] : []),
        ...(made.value !== item.popularity ? [{ key: "comparisonMoved", with: { value: item.popularity } }] : []),
      ],
    };
  }

  /**
   * Compute the final `score` and the display channels for an item and write
   * them in place. `score = (p + BETA·boost01)·gate`; `interestSignal` and
   * `gatingTopic` are the ranker's combined interest read-out for the story (§7).
   */
  applyScore(item: NewsItem, interest: TopicScoreFn): void {
    const r = interest(item.topics);
    // A stranger's few favourites don't measure the story: neither for nor against it.
    if (item.viaTag) item.popularity = getConfig().hashtagFollow.gate.neutralPopularity;
    item.score = this.scoreOf(item.popularity, r, Boolean(item.viaTag));
    item.interestSignal = r.signal;
    item.gatingTopic = r.gatingTopic;
  }

  /** `(p + BETA·boost01)·gate`; `viaTag`: only a hashtag brought the story, whose score has a cap. */
  scoreOf(popularity: number, r: InterestAnswer, viaTag = false): number {
    return this.scoreTerms(popularity, r, viaTag).value;
  }

  scoreTerms(popularity: number, r: InterestAnswer, viaTag = false): Breakdown {
    const { BETA, GATE_HIDE_EPS } = this.knobs;
    return breakdown([
      { key: "popularity", op: "start", value: popularity },
      { key: "interest", op: "add", value: BETA * r.boost01, with: { max: BETA } },
      r.gate < 1
        ? { key: "dislike", op: "times", value: r.gate, with: { topic: { topic: r.gatingTopic ?? "" }, limit: GATE_HIDE_EPS } }
        : { key: "noDislike", op: "times", value: r.gate },
      ...(viaTag ? [{ key: "hashtagCap", op: "atMost" as const, value: getConfig().hashtagFollow.gate.maxScore }] : []),
    ]);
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
