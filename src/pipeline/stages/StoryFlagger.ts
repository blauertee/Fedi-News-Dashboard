import type { StoryFlags } from "../../domain/models.js";
import type { PageMetadata } from "./MetadataEnricher.js";
import { getConfig, type AppConfig } from "../../config/Config.js";
import { hostMatches } from "../../util/url.js";
import { foldLabel, pathLabels } from "./SectionClassifier.js";

export interface FlagSignals {
  /** The article's address (after redirects). */
  url: string;
  title: string;
  /** What the page said; absent when it couldn't be read. */
  page?: Pick<PageMetadata, "ldTypes" | "ldSections" | "breadcrumb" | "metaSections" | "freeToRead" | "paywalled">;
  /** The text of the post that shared it (outlets mark subscriber stories there). */
  postText?: string;
  /** Whether the outlet is on the satire list. */
  satireOutlet?: boolean;
}

interface Tables {
  opinionLabels: Set<string>;
  satireLabels: Set<string>;
  liveLabels: Set<string>;
  opinionTypes: Set<string>;
  liveTypes: Set<string>;
  opinionTitle: RegExp;
  liveTitle: RegExp;
  paywallUrl: RegExp;
  paywallPost: RegExp;
}

let cachedSource: AppConfig["pipeline"]["storyFlagger"] | null = null;
let cached: Tables | null = null;

function tables(): Tables {
  const src = getConfig().pipeline.storyFlagger;
  if (src !== cachedSource || !cached) {
    const any = (patterns: string[]): RegExp => new RegExp(patterns.map((p) => `(?:${p})`).join("|") || "(?!)", "iu");
    cachedSource = src;
    cached = {
      opinionLabels: new Set(src.opinionLabels.map(foldLabel)),
      satireLabels: new Set(src.satireLabels.map(foldLabel)),
      liveLabels: new Set(src.liveLabels.map(foldLabel)),
      opinionTypes: new Set(src.opinionLdTypes),
      liveTypes: new Set(src.liveLdTypes),
      opinionTitle: any(src.opinionTitlePatterns),
      liveTitle: any(src.liveTitlePatterns),
      paywallUrl: any(src.paywallUrlPatterns),
      paywallPost: any(src.paywallPostPatterns),
    };
  }
  return cached;
}

/**
 * What kind of story an item is (see `StoryFlags`). Pure; vocabulary from
 * `pipeline.storyFlagger`. Each flag needs a statement — by the page, the URL,
 * the headline or the outlet — and errs towards leaving it out:
 *
 *  - **opinion**: the JSON-LD type, a section/breadcrumb/path label
 *    ("Kommentar", "Meinung", `/opinion/`), or a headline that says so
 *    ("Kommentar: …").
 *  - **paywalled**: what the page declares (`MetadataEnricher`), else a URL or
 *    post mark a publisher uses for subscriber stories. A page that says it is
 *    free wins over both. Outlets whose pages declare *every* story closed
 *    (`paywallClaimIgnoredHosts`) are judged by their own page mark only.
 *  - **satire**: the outlet, or the page's own "Satire" section.
 *  - **live**: a live blog (JSON-LD type, path, headline) or a recurring format
 *    ("tagesschau in 100 Sekunden") — news, but never one story.
 *
 * Returns undefined when nothing applies, so plain stories stay plain.
 */
export function flagStory(s: FlagSignals): StoryFlags | undefined {
  const T = tables();
  const page = s.page;
  const labels = [
    ...(page?.ldSections ?? []),
    ...(page?.breadcrumb ?? []),
    ...(page?.metaSections ?? []),
    ...pathLabels(s.url),
  ].map(foldLabel);
  const labelled = (set: Set<string>): boolean => labels.some((l) => set.has(l));
  const typed = (set: Set<string>): boolean => (page?.ldTypes ?? []).some((t) => set.has(t));

  const flags: StoryFlags = {};
  if (typed(T.opinionTypes) || labelled(T.opinionLabels) || T.opinionTitle.test(s.title)) flags.opinion = true;
  if (s.satireOutlet || labelled(T.satireLabels)) flags.satire = true;
  if (typed(T.liveTypes) || labelled(T.liveLabels) || T.liveTitle.test(s.title)) flags.live = true;
  if (isPaywalled(s, T)) flags.paywalled = true;
  return Object.keys(flags).length > 0 ? flags : undefined;
}

function isPaywalled(s: FlagSignals, T: Tables): boolean {
  if (s.page?.paywalled) return true; // the page's own mark, see `paywallPageMarkers`
  const { paywallClaimIgnoredHosts } = getConfig().pipeline.storyFlagger;
  const free = hostMatches(s.url, paywallClaimIgnoredHosts) ? undefined : s.page?.freeToRead;
  if (free !== undefined) return !free;
  return T.paywallUrl.test(s.url) || T.paywallPost.test(s.postText ?? "");
}
