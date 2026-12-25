import type { TopicId } from "./taxonomy.js";

/** The two things we keep; everything else is filtered out. */
export type ContentKind = "article" | "video";

/** Mastodon preview card (the subset the pipeline relies on). */
export interface PreviewCard {
  type: "link" | "photo" | "video" | "rich";
  url: string;
  title: string;
  description: string;
  image: string | null;
  providerName: string;
}

/** Minimal slice of a Mastodon status used by the pipeline. */
export interface MastodonStatus {
  id: string;
  uri: string;
  url: string | null;
  /** ISO 8601 timestamp; used to measure how much time the feed covers. */
  createdAt: string;
  favouritesCount: number;
  reblogsCount: number;
  card: PreviewCard | null;
  /** The post body as HTML (used as a description fallback when the linked
   *  page exposes no structured/OG description). */
  content: string;
  /** Hashtag names on the post (without the leading `#`). */
  hashtags: string[];
  /** Set when the status is an Announce (boost); the resolved original. */
  reblog: MastodonStatus | null;
  mediaAttachments: MediaAttachment[];
  account: Account;
}

export interface MediaAttachment {
  type: "image" | "video" | "gifv" | "audio" | "unknown";
  url: string;
}

export interface Account {
  id: string;
  /** `user@instance`. */
  acct: string;
  displayName: string;
  url: string;
  followersCount: number;
}

/** Summary stats derived from an engagement ring buffer (see `OutletBaseline`). */
export interface OutletBaselineStats {
  /** Number of buffered samples. */
  count: number;
  mean: number;
  /** Sample variance of the buffered log-engagement values. */
  variance: number;
}

export interface Outlet {
  domain: string;
  displayName: string;
  baseline: OutletBaselineStats;
}

/** Engagement aggregated across every sharer of the same canonical URL. */
export interface Engagement {
  favourites: number;
  reblogs: number;
}

/**
 * The last observed interaction counts of one sharer status, and when they were
 * observed (epoch ms). Kept per status so a refresh can update *some* sharers
 * (a bounded per-tick request budget, timeline deltas) and still sum correctly.
 */
export interface SharerStats extends Engagement {
  at: number;
}

/**
 * A processed item ready to render. Fields fill in progressively: card fields
 * first, enrichment (topic/tags) and score later, so a tile can paint
 * immediately and upgrade in place.
 */
export interface NewsItem {
  canonicalUrl: string;
  /** URL of the Fediverse post that surfaced this item (for attribution). */
  postUrl: string | null;
  /** Every source status (sharer) of this article, keyed by status id, with its
   *  last observed counts. `engagement` is their sum; the StatsUpdater re-fetches
   *  the stalest entries to keep it live. */
  sharers: Record<string, SharerStats>;
  /** ISO 8601 timestamp of the source post; used for the wall cache TTL. */
  sourcePostCreatedAt: string;
  kind: ContentKind;
  title: string;
  description: string;
  imageUrl: string | null;
  outletDomain: string;
  /** Raw tags as harvested from metadata, before normalization. */
  tags: string[];
  /** Normalized topic ids for this item; the leaves it sits under in the tree. */
  topics: TopicId[];
  engagement: Engagement;
  /** Normalized popularity in (0,1): sigmoid of the log-engagement z-score vs
   *  the outlet's own baseline. */
  popularity: number;
  /** Final ranking score `(p + BETA · boost01) · gate`. */
  score: number;
  /** Combined interest display value ∈ [−1,1]: positive = loved (boost/β),
   *  negative = being suppressed (−(1−gate)); ~0 = neutral. Emitted by the
   *  ranker so the tile can render it without touching the topic tree. */
  interestSignal: number;
  /** The topic id driving a negative `interestSignal` (the effective-affinity
   *  argmin), so the tile can name and offer to reset it. Null when not gated. */
  gatingTopic: TopicId | null;
  read: boolean;
  /**
   * Set (epoch ms) on items fetched by "Load older": they extend the wall
   * downward — ordered after the live items — and are exempt from the age TTL
   * for `cache.backfillKeepMs` after loading. Absent on regular items.
   */
  backfilledAt?: number;
}
