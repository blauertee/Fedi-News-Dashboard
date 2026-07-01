/**
 * Type definitions for the tunable knobs. The *values* live in `config.json`
 * (loaded at boot) with in-code fallbacks in `config/Config.ts`; this module
 * only owns the shapes so the rest of the app has stable types to import.
 *
 * Ranking and topic knobs are part of the portable PROFILE tier (export/import);
 * discovery knobs are operational defaults. See `config/Config.ts` and the
 * project `AGENTS.md` for how to add a new parameter.
 */

export interface RankingKnobs {
  /** Weight of a boost relative to a favourite in the engagement score. */
  K_BOOST: number;
  /** Below this many outlet samples, fall back to the global baseline. */
  MIN_SAMPLE: number;
  /** Interest strength β: how far full interest (r=±1) shifts the [0,1]
   *  popularity in the final score `S = p + β·r`. */
  BETA: number;
  /** Convexity c of the cubic interest response `r = (a + c·a³)/(1+c)`, which
   *  makes affinities near the extremes disproportionately strong. */
  CONVEXITY: number;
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
