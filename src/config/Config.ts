import type {
  RankingKnobs,
  TopicKnobs,
  FeedKnobs,
  ProgressiveKnobs,
  DiscoveryKnobs,
} from "./settings.js";
import { deepMerge } from "../util/merge.js";

/**
 * The single home for every tunable parameter in the app. Values are sourced
 * from `public/config.json` at boot (see `loadConfig`); the `DEFAULT_CONFIG`
 * below is the in-code fallback ("default settings parameters") used when the
 * file is absent or a key is missing. The shape mirrors the codebase modules so
 * that, opening either this file or config.json, you can see at a glance which
 * class owns a parameter.
 *
 * To add a parameter: extend the matching slice of `AppConfig`, give it a
 * default here, add the same value to `public/config.json`, and read it via
 * `getConfig()` in the owning class. See the project `AGENTS.md`.
 */

/** Progressive-loading knobs: the user-editable subset plus fixed paint bounds. */
export interface ProgressiveConfig extends ProgressiveKnobs {
  /** First paint falls back to this even if the fraction isn't reached yet. */
  FIRST_PAINT_TIMEOUT_MS: number;
  /** Tiles repositioned per reconcile tick (keeps motion calm). */
  RECONCILE_CAP: number;
  /** Mean per-tile UI-vs-ranked drift that triggers the "reorder?" prompt. */
  REORDER_DIVERGENCE_PER_TILE: number;
  /** Don't prompt to reorder below this many tiles (avoids noise). */
  REORDER_MIN_ITEMS: number;
  /** Minimum gap between reorder prompts, in ms. */
  REORDER_COOLDOWN_MS: number;
}

/** Discovery knobs plus the endpoints the discovery stages talk to. */
export interface DiscoveryConfig extends DiscoveryKnobs {
  /** Public Wikidata SPARQL endpoint (WikidataClient). */
  wikidataEndpoint: string;
}

export interface AppConfig {
  /** app/Bootstrap.ts */
  app: {
    /** User-Agent sent on every outbound request. */
    userAgent: string;
  };
  /** auth/OAuthClient.ts */
  auth: {
    scopes: string;
    /** OAuth client_name registered on each instance. */
    appName: string;
    appWebsite: string;
  };
  /** mastodon/MastodonApi.ts */
  mastodon: {
    /** `limit` for timeline page fetches. */
    timelinePageLimit: number;
  };
  pipeline: {
    /** pipeline/stages/TimelineSource.ts */
    timelineSource: {
      /** Hard cap on backfill pages so an idle feed can't page forever. */
      maxPages: number;
    };
    /** pipeline/stages/ContentFilter.ts */
    contentFilter: {
      /** Hostname fragments treated as video hosts when no card is present. */
      videoHosts: string[];
    };
    /** pipeline/stages/MetadataEnricher.ts */
    metadataEnricher: {
      /** Reverse-fetch timeout for the linked page. */
      fetchTimeoutMs: number;
      /** Max JSON-LD `mentions` harvested as topics. */
      mentionCap: number;
      /** JSON-LD @types that confirm an article. */
      articleLdTypes: string[];
      /** JSON-LD @types that confirm a video. */
      videoLdTypes: string[];
      /** @types that are page/plumbing, never a topic in about/mentions. */
      nonTopicTypes: string[];
      /** @types treated as the containing collection/section. */
      collectionTypes: string[];
      /** Breadcrumb root labels across expected languages. */
      homeLabels: string[];
      /** RegExp source matching Parse.ly-style editor codes (case-insensitive). */
      noisePrefixPattern: string;
    };
  };
  /** pipeline/stages/Ranker.ts */
  ranking: RankingKnobs;
  /** topics/TopicHierarchy.ts */
  topics: TopicKnobs;
  /** app/SettingsStore.ts (PROFILE) */
  feed: FeedKnobs;
  /** ui/Dashboard.ts + app/SettingsStore.ts */
  progressive: ProgressiveConfig;
  /** discovery/* */
  discovery: DiscoveryConfig;
  ui: {
    /** ui/Tile.ts */
    tile: {
      /** popularity z-score at/above which a tile reads as "hot". */
      hotThreshold: number;
      /** popularity z-score at/above which a tile reads as "warm". */
      warmThreshold: number;
      /** Max length of the hover description (longer text is truncated). */
      descriptionMaxChars: number;
      /** Half-duration (ms) of the card-flip swap; one full flip is twice this. */
      flipDurationMs: number;
      /** Max tiles rendered on the wall at once (top-N by score); the rest are
       *  held in reserve and flipped in when a visible tile is dismissed. */
      maxVisible: number;
    };
    /** ui/InterestsDialog.ts */
    interests: {
      priorityMin: number;
      priorityMax: number;
      priorityStep: number;
    };
    /** ui/Skeleton.ts */
    skeleton: {
      /** Placeholder tiles drawn for the skeleton first paint. */
      placeholderCount: number;
    };
  };
  /** util/log.ts (applied at module load, so only the in-code default is used) */
  logging: {
    name: string;
    minLevel: number;
    type: string;
  };
  /** util/url.ts */
  url: {
    /** Query params stripped when canonicalizing a URL for dedup. */
    trackingParams: string[];
  };
  /** app/WallCacheStore.ts */
  cache: {
    /** Tiles whose source post is older than this are dropped from the wall. */
    maxItemAgeMs: number;
  };
  /** topics/InterestLearner.ts — learning per-topic interest from behaviour. */
  learning: {
    /** Interest added to each topic of a clicked (opened) tile — positive
     *  reinforcement. idf weighting in `TopicScorer` makes a niche click count
     *  for more than a broad one, so a flat step suffices. */
    CLICK_STEP: number;
    /** Interest added to the involved topic(s) on "not interested" — a large
     *  negative ("devalue by a lot"); clamped at `ui.interests.priorityMin`. */
    NOT_INTERESTED_STEP: number;
  };
}

export const DEFAULT_CONFIG: AppConfig = {
  app: {
    userAgent:
      "FediNewsDashboard/0.1 (+https://github.com/blauertee/fedi-news-dashboard)",
  },
  auth: {
    scopes: "read read:statuses read:accounts read:follows",
    appName: "Fedi News Dashboard",
    appWebsite: "https://github.com/blauertee/fedi-news-dashboard",
  },
  mastodon: {
    timelinePageLimit: 40,
  },
  pipeline: {
    timelineSource: {
      maxPages: 10,
    },
    contentFilter: {
      videoHosts: ["youtube.com", "youtu.be", "peertube", "vimeo.com"],
    },
    metadataEnricher: {
      fetchTimeoutMs: 8000,
      mentionCap: 5,
      articleLdTypes: [
        "Article",
        "NewsArticle",
        "ReportageNewsArticle",
        "OpinionNewsArticle",
        "ReviewNewsArticle",
        "AnalysisNewsArticle",
        "BackgroundNewsArticle",
        "BlogPosting",
        "LiveBlogPosting",
      ],
      videoLdTypes: ["VideoObject"],
      nonTopicTypes: [
        "Organization",
        "WebSite",
        "WebPage",
        "CollectionPage",
        "ImageObject",
        "BreadcrumbList",
        "ListItem",
      ],
      collectionTypes: ["CollectionPage", "WebPage"],
      homeLabels: [
        "home",
        "homepage",
        "home page",
        "start",
        "startseite",
        "index",
        "accueil",
        "inicio",
        "início",
      ],
      noisePrefixPattern: "^(editor|author|byline|id|uid|tag)\\s*:",
    },
  },
  ranking: {
    K_BOOST: 2,
    W_POP: 1,
    W_TOPIC: 1,
    BASELINE_MODE: "zscore",
    MIN_SAMPLE: 8,
  },
  topics: {
    SUBSUMPTION_MIN: 0.8,
    MIN_TAG_DF: 3,
    ROOT_EMERGENCE_DF: 25,
  },
  feed: {
    MIN_TIME_WINDOW_MS: 3 * 60 * 60 * 1000, // 3 hours
  },
  progressive: {
    FIRST_PAINT_FRACTION: 0.6,
    RECONCILE_INTERVAL_MS: 30_000,
    REFRESH_INTERVAL_MS: 10 * 60 * 1000, // 10 minutes
    FIRST_PAINT_TIMEOUT_MS: 12_000,
    RECONCILE_CAP: 2,
    REORDER_DIVERGENCE_PER_TILE: 4,
    REORDER_MIN_ITEMS: 12,
    REORDER_COOLDOWN_MS: 10 * 60 * 1000,
  },
  discovery: {
    concurrency: 25,
    perRequestTimeoutMs: 7000,
    rangeBytes: 100 * 1024,
    negativeCacheTtlMs: 7 * 24 * 60 * 60 * 1000,
    wikidataEndpoint: "https://query.wikidata.org/sparql",
  },
  ui: {
    tile: {
      hotThreshold: 1.5,
      warmThreshold: 0.5,
      descriptionMaxChars: 280,
      flipDurationMs: 180,
      maxVisible: 20,
    },
    interests: {
      priorityMin: -2,
      priorityMax: 2,
      priorityStep: 0.1,
    },
    skeleton: {
      placeholderCount: 12,
    },
  },
  logging: {
    name: "fedi",
    minLevel: 0,
    type: "pretty",
  },
  url: {
    trackingParams: ["utm_", "fbclid", "gclid"],
  },
  cache: {
    maxItemAgeMs: 24 * 60 * 60 * 1000, // 24 hours
  },
  learning: {
    CLICK_STEP: 1,
    NOT_INTERESTED_STEP: -8,
  },
};

let current: AppConfig = DEFAULT_CONFIG;

/** The active config. Returns the in-code defaults until `loadConfig` resolves. */
export function getConfig(): AppConfig {
  return current;
}

/**
 * Load `config.json` and merge it over the in-code defaults. Call once at boot,
 * before constructing the app. Resilient by design: a missing/!ok/invalid file
 * leaves the defaults in place so the app still runs. The standalone `file://`
 * build can't `fetch`, so the build inlines the file as `globalThis.__APP_CONFIG__`
 * and we read that first.
 */
export async function loadConfig(url = "./config.json"): Promise<AppConfig> {
  const injected = (globalThis as Record<string, unknown>)["__APP_CONFIG__"];
  if (injected) {
    current = deepMerge(DEFAULT_CONFIG, injected);
    return current;
  }
  try {
    const res = await fetch(url, { cache: "no-cache" });
    if (res.ok) {
      current = deepMerge(DEFAULT_CONFIG, await res.json());
    }
  } catch {
    // Keep DEFAULT_CONFIG — e.g. opened from file:// without the inlined global.
  }
  return current;
}
