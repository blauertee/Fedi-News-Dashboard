/**
 * Ranking + discovery knobs. Ranking knobs are part of the portable PROFILE
 * tier (export/import); discovery knobs are operational defaults.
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
