import type { NewsItem } from "../domain/models.js";
import { getConfig } from "../config/Config.js";
import { cameOutAt } from "../util/age.js";
import { storyMatcherInSlices } from "./StoryClusterer.js";

/** What matching needs to know of a story read earlier (`app/ReadHistoryStore`). */
export interface ReadStory {
  url: string;
  title: string;
  description: string;
  tags: string[];
  outletDomain: string;
  /** When it came out (`util/age.cameOutOn`). */
  publishedAt: string;
}

/**
 * Which items of `pool` report the next step of a story in `read` — "What
 * happened next" on the front page. Answers with the title of the newest such
 * story, or null.
 *
 * It is the question `StoryClusterer` answers, asked over days: enough telling
 * facts in common in both headlines. What rules two articles out as *the same*
 * news — one tells of a turn of events, or they come from one outlet — is the
 * point here, so those rules are off; an item published right after the story
 * read is the same news and doesn't count (`pipeline.followUps`).
 */
export async function followUpMatcher(
  pool: readonly NewsItem[],
  read: readonly ReadStory[],
  now: number,
): Promise<(item: NewsItem) => string | null> {
  const { windowMs, minGapMs, threshold } = getConfig().pipeline.followUps;
  const known = new Set(read.map((r) => r.url));
  const recent = read
    .filter((r) => now - Date.parse(r.publishedAt) <= windowMs)
    .sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt));
  if (recent.length === 0) return () => null;
  const before = recent.map((r) => ({ story: r, item: asItem(r) }));
  const matcher = await storyMatcherInSlices([...pool.filter((i) => !known.has(i.canonicalUrl)), ...before.map((b) => b.item)], {}, {
    ...getConfig().pipeline.storyClusterer,
    threshold,
    sameOutletThreshold: threshold,
    windowMs,
    sameOutletWindowMs: windowMs,
    turnPatterns: [],
    apartDiscount: 0,
  });
  return (item) => {
    if (known.has(item.canonicalUrl)) return null;
    const at = cameOutAt(item);
    const match = before.find((b) => at - Date.parse(b.story.publishedAt) >= minGapMs && matcher.alike(item, b.item));
    return match?.story.title ?? null;
  };
}

/** A remembered story as the matcher sees one: only its words, time and outlet count. */
function asItem(r: ReadStory): NewsItem {
  return {
    canonicalUrl: r.url,
    postUrl: null,
    sharers: {},
    sourcePostCreatedAt: r.publishedAt,
    kind: "article",
    title: r.title,
    description: r.description,
    imageUrl: null,
    outletDomain: r.outletDomain,
    tags: r.tags,
    topics: [],
    engagement: { favourites: 0, reblogs: 0 },
    popularity: 0,
    score: 0,
    interestSignal: 0,
    gatingTopic: null,
    read: true,
  };
}
