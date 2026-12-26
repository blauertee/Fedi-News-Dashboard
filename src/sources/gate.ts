import type { NewsItem } from "../domain/models.js";
import { atLeast, standingOfStory, type SourceLookup, type Standing } from "./standing.js";
import { siteOf } from "./sourceKind.js";
import { isBoostedOnly } from "../pipeline/sharers.js";

/**
 * What of the pool may be on the page, by where it comes from (docs/ARCHITECTURE.md,
 * "Whose stories"). Pages that are no news at all never got this far (`noNewsKind`,
 * `noNewsPage`); this is about whom to believe. Pure.
 */

/**
 * What to do with stories the followed accounts merely boosted: show those from news
 * sources, show none, or show whatever calls itself an article or a video.
 */
export type SharedPosts = "news" | "none" | "all";
export const SHARED_POSTS: readonly SharedPosts[] = ["news", "none", "all"];

export type GateProblem =
  /** Only boosted, and the user wants none of those. */
  | "boosted"
  /** Only boosted, by people, and nothing says that a newsroom published it. */
  | "unknownSource"
  /** A clip or a platform's video that isn't a newsroom's. */
  | "unknownVideo"
  /** Its page couldn't be read, and its source is no known newsroom. */
  | "unconfirmed"
  /** A page without a date, or somebody's diary (`sources/pageClaim`). */
  | "noStory";

export interface StoryGate {
  mode: SharedPosts;
  problem(item: NewsItem): GateProblem | null;
  standingOf(item: NewsItem): Standing;
}

/** Whether the site's own account posted the story: then its word is enough, whether the page can be read or not. */
function isOwnPost(item: NewsItem, known: SourceLookup): boolean {
  const site = siteOf(item.outletDomain);
  return Object.values(item.sharers).some((s) => s.followed && known.voiceOf(s.acct) === site);
}

export function storyGate(mode: SharedPosts, known: SourceLookup): StoryGate {
  const standingOf = (item: NewsItem): Standing => standingOfStory(item, known);
  return {
    mode,
    standingOf,
    problem(item) {
      if (item.viaTag) return null; // judged at the door (`hashtags/TagGate`)
      const boosted = isBoostedOnly(item);
      if (mode === "none" && boosted) return "boosted";
      if (mode === "all") return null;
      const standing = standingOf(item);
      if (item.claim === "page" && standing !== "trusted") return "noStory";
      if (atLeast(standing, "probable")) return null;
      if (item.kind === "video") return "unknownVideo";
      if (boosted) return "unknownSource";
      return item.claim === undefined && !isOwnPost(item, known) ? "unconfirmed" : null;
    },
  };
}
