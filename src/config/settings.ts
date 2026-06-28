/**
 * Ranking + topic + discovery knobs. Ranking and topic knobs are part of the
 * portable PROFILE tier (export/import); discovery knobs are operational
 * defaults.
 */

export type BaselineMode = "mean_ratio" | "zscore";

export interface RankingKnobs {
  /** Weight of a boost relative to a favourite in the engagement score. */
  K_BOOST: number;
  /** Weight of popularity in the final score. */
  W_POP: number;
  /** Weight of per-topic interest in the final score. */
  W_TOPIC: number;
  BASELINE_MODE: BaselineMode;
  /** Below this many samples, fall back to raw engagement. */
  MIN_SAMPLE: number;
}

export const DEFAULT_RANKING_KNOBS: RankingKnobs = {
  K_BOOST: 2,
  W_POP: 1,
  W_TOPIC: 1,
  BASELINE_MODE: "zscore",
  MIN_SAMPLE: 8,
};

export interface TopicKnobs {
  /** Min P(parent|child) for a subsumption edge in the topic tree. */
  SUBSUMPTION_MIN: number;
  /** Min document frequency before a tag enters the vocabulary (noise floor). */
  MIN_TAG_DF: number;
  /** Min df for an unsubsumed tag to stand as its own emergent root. */
  ROOT_EMERGENCE_DF: number;
}

export const DEFAULT_TOPIC_KNOBS: TopicKnobs = {
  SUBSUMPTION_MIN: 0.8,
  MIN_TAG_DF: 3,
  ROOT_EMERGENCE_DF: 25,
};

export interface FeedKnobs {
  /**
   * The feed backfills until the loaded tiles span at least this much time
   * (newest minus oldest status). User-editable; part of the portable PROFILE
   * tier.
   */
  MIN_TIME_WINDOW_MS: number;
}

export const DEFAULT_FEED_KNOBS: FeedKnobs = {
  MIN_TIME_WINDOW_MS: 3 * 60 * 60 * 1000, // 3 hours
};

export interface ProgressiveKnobs {
  /** Paint the wall once this fraction (0–1) of candidates have settled. */
  FIRST_PAINT_FRACTION: number;
  /** How often the wall nudges tiles toward ranked order, in ms. */
  RECONCILE_INTERVAL_MS: number;
}

export const DEFAULT_PROGRESSIVE_KNOBS: ProgressiveKnobs = {
  FIRST_PAINT_FRACTION: 0.6,
  RECONCILE_INTERVAL_MS: 30_000,
};

/** First paint falls back to this even if the fraction isn't reached yet. */
export const FIRST_PAINT_TIMEOUT_MS = 12_000;

/** Tiles repositioned per reconcile tick (keeps motion calm). */
export const RECONCILE_CAP = 2;

export interface DiscoveryKnobs {
  /** Bounded concurrency for the rel="me" homepage sweep. */
  concurrency: number;
  perRequestTimeoutMs: number;
  /** Head-only read cap (Range: bytes=0-N). */
  rangeBytes: number;
  /** TTL for caching "this domain has no fediverse handle". */
  negativeCacheTtlMs: number;
}

export const DEFAULT_DISCOVERY_KNOBS: DiscoveryKnobs = {
  concurrency: 25,
  perRequestTimeoutMs: 7000,
  rangeBytes: 100 * 1024,
  negativeCacheTtlMs: 7 * 24 * 60 * 60 * 1000,
};
