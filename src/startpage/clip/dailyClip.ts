import type { NewsItem, VideoInfo } from "../../domain/models.js";
import type { DailyClipConfig } from "../../config/Config.js";
import { getConfig } from "../../config/Config.js";

/**
 * The daily clip: one short news video, always the latest edition of the same
 * programme, as a reliable reason to open the page. Pure types and helpers;
 * fetching is `DailyClipProvider`, caching and the choice `DailyClipService`.
 */
export interface DailyClip {
  /** The configured clip this is an edition of. */
  clipId: string;
  title: string;
  /** Epoch ms. */
  publishedAt: number;
  /** Seconds, 0 = unknown. */
  durationSec: number;
  /** The still on the outlet's server — only for use once the person pressed play. */
  poster: string | null;
  /** The same still as a data URL, so the page can show it without a request. */
  posterData: string | null;
  /** What `VideoPlayerDialog` plays (the same shape as `NewsItem.video`). */
  video: VideoInfo;
  sourceName: string;
  /** The edition's page at the outlet. */
  sourceUrl: string;
}

/** The clip as the item the wall's player takes. It never joins the wall: no post, no topics to learn from. */
export function clipAsNewsItem(clip: DailyClip): NewsItem {
  return {
    canonicalUrl: clip.sourceUrl,
    postUrl: null,
    sharers: {},
    sourcePostCreatedAt: new Date(clip.publishedAt).toISOString(),
    kind: "video",
    title: clip.title,
    description: "",
    imageUrl: clip.poster,
    outletDomain: clip.sourceName,
    tags: [],
    topics: [],
    engagement: { favourites: 0, reblogs: 0 },
    popularity: 0,
    score: 0,
    interestSignal: 0,
    gatingTopic: null,
    read: false,
    video: clip.video,
  };
}

/** What the app knows about the outlets someone follows, without asking anyone. */
export interface FollowEvidence {
  /** Domains of the stories on the wall (`NewsItem.outletDomain`). */
  outletDomains?: Iterable<string>;
  /** Followed accounts, `user@server`, where a caller has them at hand. */
  accts?: Iterable<string>;
}

/** The configured clips whose outlet the person evidently follows. */
export function clipsToOffer(evidence: FollowEvidence): DailyClipConfig[] {
  const domains = new Set([...(evidence.outletDomains ?? [])].map((d) => d.toLowerCase()));
  const accts = new Set([...(evidence.accts ?? [])].map((a) => a.toLowerCase().replace(/^@/, "")));
  return getConfig().startPage.dailyClip.clips.filter(
    (c) => c.outletDomains.some((d) => domains.has(d)) || c.outletAccts.some((a) => accts.has(a)),
  );
}
