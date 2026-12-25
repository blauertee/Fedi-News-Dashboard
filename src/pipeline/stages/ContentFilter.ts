import type { ContentKind, MastodonStatus } from "../../domain/models.js";
import { getConfig } from "../../config/Config.js";
import { hostMatches } from "../../util/url.js";

/**
 * Pipeline stage 3. Keeps only statuses that resolve to an article or a video,
 * cheapest signal first (see README "Filtering"). Page-metadata confirmation
 * (og:type / JSON-LD @type) happens later in MetadataEnricher.
 */
export class ContentFilter {
  classify(status: MastodonStatus): ContentKind | null {
    const card = status.card;

    // 1. Mastodon card type (free from the timeline). A `video` card is the
    //    post's primary content (YouTube, PeerTube, …), so it wins outright.
    if (card?.type === "video") return "video";
    if (card?.type === "photo") return null;

    const videoHosts = getConfig().pipeline.contentFilter.videoHosts;

    // 2. A link/rich card means the post points to an article — unless it
    //    points to a video platform (Mastodon sometimes gets no oEmbed there,
    //    e.g. Dailymotion, and leaves a plain link card). Prefer the card over
    //    any attached native video: posts that link to a story but also carry a
    //    video clip (e.g. taz) should surface as the article, not the clip.
    //    MetadataEnricher confirms the kind from the page (`og:type video.*`
    //    makes it a video; a page that is neither is pruned).
    if (card?.type === "link" || card?.type === "rich") {
      return hostMatches(card.url, videoHosts) ? "video" : "article";
    }

    // 3. Native Fediverse video (no article link card to prefer instead).
    if (status.mediaAttachments.some((m) => m.type === "video" || m.type === "gifv")) {
      return "video";
    }

    // 4. Known video hosts (no card at all) — by host name, never a substring
    //    (a path or query containing "youtube.com" is not a video).
    const url = card?.url ?? status.url ?? "";
    if (hostMatches(url, videoHosts)) return "video";

    return null;
  }

  /**
   * A post that links out but carries **no preview card yet**. Mastodon fetches
   * link cards asynchronously after a post arrives, so a status seen within
   * seconds of posting can lack the card that would make it an article. Such a
   * post isn't classifiable now, but may be on a later look — the refresher
   * remembers it as "pending card" and re-checks it a bounded number of times.
   * Mentions and hashtags (`class="mention"`/`"hashtag"`, `rel="tag"`) are
   * links too and don't count; posts with media attachments never get a card
   * from Mastodon, so they don't qualify either.
   */
  awaitingCard(status: MastodonStatus): boolean {
    if (status.card || status.mediaAttachments.length > 0) return false;
    for (const tag of status.content.match(/<a\b[^>]*>/gi) ?? []) {
      if (!/\bhref\s*=\s*["']?https?:/i.test(tag)) continue;
      if (/\bclass\s*=\s*["'][^"']*\b(mention|hashtag)\b/i.test(tag)) continue;
      if (/\brel\s*=\s*["'][^"']*\btag\b/i.test(tag)) continue;
      return true;
    }
    return false;
  }
}
