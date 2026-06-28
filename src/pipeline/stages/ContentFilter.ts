import type { ContentKind, MastodonStatus } from "../../domain/models.js";

const VIDEO_HOSTS = ["youtube.com", "youtu.be", "peertube", "vimeo.com"];

/**
 * Pipeline stage 3. Keeps only statuses that resolve to an article or a video,
 * cheapest signal first (see README "Filtering"). Page-metadata confirmation
 * (og:type / JSON-LD @type) happens later in MetadataEnricher.
 */
export class ContentFilter {
  classify(status: MastodonStatus): ContentKind | null {
    const card = status.card;

    // 1. Mastodon card type (free from the timeline).
    if (card?.type === "video") return "video";
    if (card?.type === "photo") return null;

    // 2. Native Fediverse video.
    if (status.mediaAttachments.some((m) => m.type === "video" || m.type === "gifv")) {
      return "video";
    }

    // 3. Known video hosts.
    const url = card?.url ?? status.url ?? "";
    if (VIDEO_HOSTS.some((host) => url.includes(host))) return "video";

    // 4. A link/rich card is a candidate article (confirmed on enrich).
    if (card?.type === "link" || card?.type === "rich") return "article";

    return null;
  }
}
