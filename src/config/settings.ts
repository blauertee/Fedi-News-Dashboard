/**
 * Type definitions for the tunable knobs. The *values* live in `config.json`
 * (loaded at boot) with in-code fallbacks in `config/Config.ts`; this module
 * only owns the shapes so the rest of the app has stable types to import.
 *
 * Only `FeedKnobs` and `ProgressiveKnobs` are user-editable (Settings dialog):
 * `app/SettingsStore` persists them in the portable PROFILE tier, so they travel
 * with a saved profile file. Ranking, learning, topic and discovery knobs are
 * operational defaults read from config — nobody edits them per user, so they
 * are not stored (the user's lasting ranking input is the per-topic affinity in
 * the topic tree, which is in PROFILE). See `config/Config.ts` and the project
 * `AGENTS.md` for how to add a new parameter.
 */

export interface RankingKnobs {
  /** Weight of a boost relative to a favourite in the engagement score. */
  K_BOOST: number;
  /** Capacity of each outlet's log-engagement ring buffer. μ/σ are computed
   *  over the last this-many samples, so an old outlet stays current. */
  BASELINE_WINDOW: number;
  /** Shrinkage weight (pseudo-samples) of the pooled all-outlets baseline: a
   *  fresh outlet is judged against the pool, then blends toward its own stats
   *  as its buffer fills — no hard sample-count switch. */
  SHRINKAGE_K: number;
  /** Variance floor (log-space σ) so a low-variance outlet can't produce an
   *  exploding z-score from one slightly-engaged post. */
  SIGMA_MIN: number;
  /** Absolute-popularity weight ∈ [0,1]. Popularity is a blend of the per-outlet
   *  z-score (`p_rel`, "unusual for this outlet") and an absolute z-score against
   *  the pooled all-outlets baseline (`p_abs`, raw virality):
   *  `p = (1−W_ABS)·p_rel + W_ABS·p_abs`. `0` = pure per-outlet (a quiet outlet's
   *  modest post can bury a viral one); `1` = pure absolute. The relativity-vs-
   *  virality dial. */
  W_ABS: number;
  /** Interest strength β: the maximum additive boost a fully-loved item gets
   *  over its popularity in `score = (p + β·boost01)·gate`. */
  BETA: number;
  /** Boost curve exponent γ, applied to the *affinity*: a topic's contribution is
   *  `w(t)·a_t^γ`, so a strong preference pulls disproportionately harder than a
   *  mild one without the specificity weight also being squared away. */
  CONVEXITY: number;
  /** Corpus fraction at/below which a topic counts as fully specific (w's idf
   *  ceiling). Anchoring this at a *meaningful* rarity — rather than at the
   *  noise floor — stops every one-off keyword from saturating at w=1. */
  SPECIFICITY_REF: number;
  /** Exponent on the specificity term. >1 makes the anti-takeover damping steep,
   *  so a loved *broad* root's contribution falls off much faster than a loved
   *  niche's and can never overturn a clear popularity lead. */
  SPECIFICITY_EXP: number;
  /** Support half-point: a topic's confidence is `df/(df + SUPPORT_K)`, so a tag
   *  seen a handful of times is treated as under-attested noise rather than as
   *  maximally informative. Together with the specificity term this makes the
   *  boost weight an inverted-U peaking at genuinely attested niche topics. */
  SUPPORT_K: number;
  /** Gate below which an item is filtered off the wall entirely (a learned or
   *  manual hide that has reached, in effect, "gone"). */
  GATE_HIDE_EPS: number;
}

export interface LearningKnobs {
  /** Open step α: on open, each topic approaches +1 by `α·g·(1−a)`. Calibrated
   *  so one open nudges an item ≈1 rank on a nominal feed. */
  CLICK_STEP: number;
  /** Dismiss step ρ: on "not interested", each topic approaches −1 by
   *  `ρ·g·(a+1)` — geometric decay of the gate toward a hide. */
  DISMISS_DECAY: number;
  /** How an interaction's credit is split across the item's topics: each step is
   *  scaled by `k^-CREDIT_SPLIT` for a `k`-topic item (0 = no split, 0.5 = 1/√k,
   *  1 = 1/k). Stops one click on a keyword-stuffed page from minting a dozen
   *  full-strength affinities. */
  CREDIT_SPLIT: number;
  /** Breadth-confidence half-point: `g = R0/(R0 + df/N)`, so a tag on the
   *  fraction `df/N = R0` of items learns at half speed. Scale-free (uses the
   *  breadth fraction, not the raw count) so old profiles stay trainable. */
  R0: number;
}

export interface TopicKnobs {
  /** Min P(parent|child) for a subsumption edge in the topic tree. */
  SUBSUMPTION_MIN: number;
  /** Min document frequency before a tag enters the vocabulary (noise floor). */
  MIN_TAG_DF: number;
  /** Min df for an unsubsumed tag to stand as its own emergent root. */
  ROOT_EMERGENCE_DF: number;
}

export interface FeedKnobs {
  /**
   * The feed backfills until the loaded tiles span at least this much time
   * (newest minus oldest status). User-editable; part of the portable PROFILE
   * tier.
   */
  MIN_TIME_WINDOW_MS: number;
}

export interface ProgressiveKnobs {
  /** Paint the wall once this fraction (0–1) of candidates have settled. */
  FIRST_PAINT_FRACTION: number;
  /** How often the wall nudges tiles toward ranked order, in ms. */
  RECONCILE_INTERVAL_MS: number;
  /** How often the feed refreshes in the background, in ms (0 disables). */
  REFRESH_INTERVAL_MS: number;
}

export interface DiscoveryKnobs {
  /** Bounded concurrency for the rel="me" homepage sweep. */
  concurrency: number;
  perRequestTimeoutMs: number;
  /** Head-only read cap (Range: bytes=0-N). */
  rangeBytes: number;
  /** TTL for caching "this domain has no fediverse handle". */
  negativeCacheTtlMs: number;
}
