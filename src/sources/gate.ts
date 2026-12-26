import type { NewsItem } from "../domain/models.js";
import { atLeast, standingOfStory, type SourceLookup, type Standing } from "./standing.js";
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
  /** Only boosted, and a page without a date or somebody's diary, of a source not known well (`sources/pageClaim`). */
  | "noStory"
  /** A clip or a platform's video that isn't a newsroom's. */
  | "unknownVideo";

export interface StoryGate {
  mode: SharedPosts;
  problem(item: NewsItem): GateProblem | null;
  standingOf(item: NewsItem): Standing;
}

/**
 * Whom the user follows they chose: an article such an account posts itself is shown,
 * whether its page can be read or not — unless it is something that is never news, which
 * the pipeline has dropped by then. Somebody has to vouch for what was only passed on, and
 * for a video, whose page says nothing.
 */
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
      if (item.kind === "video") return atLeast(standingOf(item), "probable") ? null : "unknownVideo";
      if (!boosted) return null;
      const standing = standingOf(item);
      if (item.claim === "page" && standing !== "trusted") return "noStory";
      return atLeast(standing, "probable") ? null : "unknownSource";
    },
  };
}
