import type {
  RankingKnobs,
  TopicKnobs,
  FeedKnobs,
  LearningKnobs,
  ProgressiveKnobs,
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
  /** Lower clamp for a user-set FIRST_PAINT_FRACTION (app/SettingsStore.ts). */
  FIRST_PAINT_FRACTION_MIN: number;
  /** Lower clamp for a user-set RECONCILE_INTERVAL_MS (app/SettingsStore.ts). */
  RECONCILE_INTERVAL_MIN_MS: number;
  /** Lower clamp for a non-zero REFRESH_INTERVAL_MS (app/SettingsStore.ts). */
  REFRESH_INTERVAL_MIN_MS: number;
}

/**
 * The outlet types Discover groups sources by (a filter in the panel). Each
 * Wikidata class in `discovery.wikidata.classes` maps to one; the panel's
 * labels live under `discover.category` in the locale files.
 */
export type DiscoverCategory = "publicBroadcaster" | "broadcast" | "press" | "online" | "agency";

/** One outlet language Discover offers (discovery/WikidataClient.ts). */
export interface DiscoverLanguageScope {
  /** Wikidata item of the language, matched against "language of work" (P407). */
  language: string;
  /**
   * Countries (ISO 3166 code -> Wikidata item) whose outlets count when an
   * item states no language at all (broadcasters often don't), matched against
   * "country" (P17). Also the panel's country filter, in this order.
   */
  countries: Record<string, string>;
}

/** A Mastodon server run by a publisher itself (discovery/DirectoryProvider.ts). */
export interface PublisherInstance {
  /** Host name, e.g. `ard.social`. Every local account on it is the publisher's own. */
  host: string;
  /** Outlet language tags (keys of `discovery.wikidata.languages`) it serves. */
  languages: string[];
  /** ISO country codes of the publisher (for the country filter). */
  countries: string[];
  /** The outlet type its accounts are listed under. */
  category: DiscoverCategory;
  /**
   * Whether staff have personal accounts there next to the outlet's own. A
   * Mastodon account doesn't say which of the two it is, so on such a server
   * only accounts something identifies (Wikidata, the "automated" flag) are
   * listed as outlets; the rest go to the journalists' group.
   */
  staffAccounts: boolean;
}

/** discovery/* — finding and following news sources (the Discover panel). */
export interface DiscoveryConfig {
  /** discovery/WikidataClient.ts — the primary source of candidate outlets. */
  wikidata: {
    /** Public SPARQL endpoint (CORS-enabled; asks for a descriptive User-Agent). */
    endpoint: string;
    /** The query's own timeout; WDQS gives up at 60 s anyway. */
    timeoutMs: number;
    /** How long one language's result list is reused before asking again. */
    cacheTtlMs: number;
    /** `LIMIT` on the query — a cap on candidates per language. */
    maxCandidates: number;
    /** Width (px) of the Wikimedia Commons thumbnail used for an outlet's logo. */
    logoWidthPx: number;
    /** Page the panel's "Sources from Wikidata" link opens. */
    sourceUrl: string;
    /** Outlet languages offered, by BCP-47 primary language tag. */
    languages: Record<string, DiscoverLanguageScope>;
    /**
     * Direct "instance of" (P31) classes that count as news media, each with
     * its category. Derived from the subclass tree by
     * `scripts/dev/wikidata-classes.mjs` (a live subclass walk is too slow for
     * the panel); blogs, podcasts, academic journals and fan magazines are
     * left out on purpose — they aren't news outlets.
     */
    classes: Record<string, DiscoverCategory>;
    /**
     * "Field of work" (P101) values that count as well: some newsrooms (e.g.
     * ProPublica, Correctiv) are only classed as "nonprofit organization".
     */
    fieldsOfWork: Record<string, DiscoverCategory>;
    /** Classes (P31) or genres (P136) that mark satire — labelled and listed last. */
    satireClasses: string[];
    /** Classes that rule an item out whatever else it is: academic journals. */
    excludedClasses: string[];
  };
  /** discovery/DirectoryProvider.ts — servers run by publishers themselves. */
  publisherInstances: PublisherInstance[];
  directory: {
    /** `limit` of one `/api/v1/directory?local=true` page (Mastodon caps at 80). */
    pageLimit: number;
    timeoutMs: number;
    /** How long a server's directory is reused before asking again. */
    cacheTtlMs: number;
    /** Most bytes read of one answer. */
    maxBytes: number;
  };
  /** discovery/ProfileLookup.ts — public profile lookups on each account's own server. */
  profiles: {
    timeoutMs: number;
    /** How long a looked-up profile (followers, last post, moved) is reused. */
    cacheTtlMs: number;
    /** How long "this account couldn't be looked up" is remembered. */
    negativeCacheTtlMs: number;
    /** Cap on remembered profiles; the oldest are dropped first. */
    maxEntries: number;
    /** Accounts looked up at once — below `net.scrapeConcurrency`, so the wall's own page fetches still get through. */
    concurrency: number;
    /** Most bytes read of one answer (any server can be behind an address). */
    maxBytes: number;
    /** Longest display name / bio (HTML) kept of an account. */
    nameMaxChars: number;
    noteMaxChars: number;
  };
  /** Host suffixes never contacted for a lookup: names of a home or office network. */
  privateHostSuffixes: string[];
  /** No post for this many days marks an account as inactive (left out of "Follow all"). */
  inactiveAfterDays: number;
  /**
   * An account younger than this that nothing confirms is marked as new and
   * left out of "Follow all": Wikidata can be edited by anyone, and an
   * impostor's account is usually a fresh one.
   */
  newAccountDays: number;
  /** discovery/FollowService.ts: how long an address -> account id resolution on the user's server is reused. */
  resolveCacheTtlMs: number;
  /** discovery/FollowService.ts — reading whom the user already follows. */
  following: {
    /** `limit` of one `/api/v1/accounts/:id/following` page. */
    pageLimit: number;
    /** Pages read at most; past that, "already following" shows when Follow is clicked. */
    maxPages: number;
  };
  follow: {
    /** Most accounts one "Follow all shown" click follows. */
    maxBatch: number;
    /** "Follow all" gives up after this many failures in a row (connection gone, server trouble). */
    maxFailuresInARow: number;
  };
  /** app/SourceSeeder.ts — filling the wall from newly followed accounts' recent posts. */
  seed: {
    /** Accounts seeded per run (the first ones followed). */
    maxAccounts: number;
    /** `limit` of each account's `/api/v1/accounts/:id/statuses` page. */
    statusesPerAccount: number;
    /** API requests one seeding run may spend. */
    requestBudget: number;
  };
}

export interface AppConfig {
  /** app/Bootstrap.ts + app/App.ts */
  app: {
    /** User-Agent sent on every outbound request. */
    userAgent: string;
  };
  /** platform/ext/HostAccess.ts (browser extension only) */
  extension: {
    /**
     * The host permissions article details need — what the manifest's
     * `host_permissions` grants at install and the user can withdraw later.
     * Checked at startup (and on every change); when missing, a banner offers
     * to ask for them again. Must match `public/ext/manifest.base.json`.
     */
    hostOrigins: string[];
  };
  /** auth/OAuthClient.ts */
  auth: {
    /**
     * OAuth scopes registered with the app and asked for at sign-in: reading,
     * plus following and list management for Discover. A changed value
     * re-registers the app on the next sign-in (the cached registration
     * remembers its scopes).
     */
    scopes: string;
    /** OAuth client_name registered on each instance. */
    appName: string;
    appWebsite: string;
    /**
     * Android only (auth/AuthFlow.ts `CapacitorAuthFlow`): the custom-scheme
     * deep link the instance redirects to after authorization. Must match the
     * intent-filter in `android/app/src/main/AndroidManifest.xml` byte for byte
     * — it is registered with the instance, sent on the authorize URL, and
     * re-sent at token exchange, and all three have to agree.
     */
    androidRedirectUri: string;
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
      /**
       * Timeline pages one "Load older" click may fetch (`max_id` paging below
       * the oldest status the wall has covered) — bounds each click's cost.
       */
      olderPagesPerClick: number;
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
      /**
       * Hard cap (bytes) on how much of an article page is downloaded and
       * DOM-parsed. The read also stops early once `</head>` plus a usable
       * JSON-LD article node is in hand (see `MetadataEnricher`).
       */
      maxBytes: number;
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
      /** normalized popularity p∈[0,1] at/above which a tile reads as "hot". */
      hotThreshold: number;
      /** normalized popularity p∈[0,1] at/above which a tile reads as "warm". */
      warmThreshold: number;
      /** Max length of the hover description (longer text is truncated). */
      descriptionMaxChars: number;
      /** Half-duration (ms) of the card-flip swap; one full flip is twice this. */
      flipDurationMs: number;
      /** Max tiles rendered on the wall at once (top-N by score); the rest are
       *  held in reserve and flipped in when a visible tile is dismissed. */
      maxVisible: number;
      /** |interestSignal| at/above which the loved/suppressed badge shows. */
      interestBadgeThreshold: number;
      /** Min gap (px) between the "Not interested" menu and the viewport edge. */
      menuViewportMarginPx: number;
      /** Gap (px) between the caret and the "Not interested" menu. */
      menuOffsetPx: number;
    };
    /** ui/InterestsDialog.ts */
    interests: {
      /** Neutral affinity on the −1..1 scale; learning and manual picks centre here. */
      neutral: number;
      /** Discrete affinity levels the dialog offers (a values), low → high. */
      levels: number[];
      /** |affinity| at/above which the heat-bar tints up/down instead of neutral. */
      heatToneThreshold: number;
    };
    /** ui/SettingsDialog.ts */
    settingsDialog: {
      /** Step (in percent) of the first-paint threshold input. */
      firstPaintStepPercent: number;
    };
    /** ui/Dashboard.ts + ui/WallFooter.ts — growing the wall, and applying updates. */
    wall: {
      /** Tiles one "Show more" (or one automatic reveal) adds from the reserve. */
      showMoreBatch: number;
      /** Reveal the next batch automatically when the end of the wall nears the viewport. */
      autoReveal: boolean;
      /** How close (px) the end of the wall must come to the viewport to auto-reveal. */
      autoRevealMarginPx: number;
      /**
       * Automatic reveals stop once this many tiles are shown; past it the
       * "Show more" button needs a click (no endless doom-scroll).
       */
      autoRevealLimit: number;
      /** Scrolled less than this (px) from the top counts as "at the top". */
      atTopPx: number;
      /** No pointer/keyboard/scroll input for this long (ms) counts as idle. */
      idleMs: number;
      /**
       * Apply new top stories in place (card flips) when the user is at the top
       * and idle, or the tab is hidden and at the top — instead of the pill.
       */
      autoApplyWhenIdle: boolean;
    };
    /** ui/StatusBar.ts */
    statusBar: {
      /** How often (ms) "Updated X min ago" re-renders. */
      tickMs: number;
    };
    /** ui/DiscoverPanel.ts + app/DiscoverController.ts */
    discover: {
      /** Longest outlet description shown in a result row (longer is cut). */
      descriptionMaxChars: number;
      /** Size (px) of a result row's avatar / logo. */
      avatarPx: number;
      /** Open Discover by itself once per sign-in when the first load finds no news. */
      firstRunAutoOpen: boolean;
      /** While results stream in, rows are re-sorted at most this often. */
      reorderMs: number;
      /** ...and not at all until this long after the list was last touched or scrolled. */
      reorderHoldMs: number;
      /** A click on a row that moved this recently is ignored: it was aimed at another one. */
      misclickGuardMs: number;
    };
  };
  /** lang/locale.ts + main.ts — which locale the UI speaks. */
  i18n: {
    /**
     * BCP-47 tags of the locales the app ships (`public/lang/<tag>.json`). The
     * browser's preferred languages are matched against this list (exact tag,
     * then the first entry with the same primary subtag); the language pickers
     * list them by their own names.
     */
    supportedLocales: string[];
    /** Used when neither the stored choice nor the browser's languages match. */
    defaultLocale: string;
  };
  /** util/log.ts (applied at module load, so only the in-code default is used) */
  logging: {
    name: string;
    /** tslog level for shipped builds (extension, Android, standalone, tests). */
    minLevel: number;
    type: string;
    /** tslog level on the localhost dev page (see util/devPage.ts). */
    devMinLevel: number;
  };
  /** util/url.ts */
  url: {
    /** Query params stripped when canonicalizing a URL for dedup. */
    trackingParams: string[];
    /** `truncate` cuts at the last space only if it falls past this fraction of max. */
    truncateMinBreakFraction: number;
  };
  /** app/WallCacheStore.ts */
  cache: {
    /** Tiles whose source post is older than this are dropped from the wall. */
    maxItemAgeMs: number;
    /**
     * Tiles fetched by "Load older" are exempt from `maxItemAgeMs` for this long
     * after they were loaded (they're old by definition), then age out as usual.
     */
    backfillKeepMs: number;
  };
  /** topics/InterestLearner.ts — learning per-topic affinity from behaviour. */
  learning: LearningKnobs;
  /** platform/net/NetFacade.ts (constructed in app/Bootstrap.ts) */
  net: {
    /** In-flight cap for calls to the user's instance (API + OAuth pool). */
    apiConcurrency: number;
    /** Global in-flight cap for article scrapes (separate pool from the API). */
    scrapeConcurrency: number;
    /** In-flight cap per scraped host (inside `scrapeConcurrency`). */
    scrapePerHost: number;
    /** platform/net/RateLimitGate.ts — honouring 429 / `X-RateLimit-*`. */
    rateLimit: {
      /** Pause API calls until `X-RateLimit-Reset` once `Remaining` falls to this. */
      minRemaining: number;
      /** First backoff after a 429 that carries no reset hint (doubles per repeat). */
      defaultBackoffMs: number;
      /** Ceiling for that exponential backoff. */
      maxBackoffMs: number;
    };
    /**
     * Timeout for instance calls (API, OAuth) that don't set their own — a hung
     * call would otherwise stall the refresh-lock holder and every other tab.
     */
    apiTimeoutMs: number;
    /** Slack past a request's timeout before the facade abandons a backend that ignores it. */
    deadlineGraceMs: number;
  };
  /** topics/CooccurrenceStore.ts */
  cooccurrence: {
    /** Max distinct tags kept in `df`; beyond it the rarest (then oldest) are pruned. */
    maxTags: number;
    /** Max tag pairs kept in `co`; beyond it the rarest (then oldest) are pruned. */
    maxPairs: number;
    /** Prune down to this fraction of a cap (hysteresis: not on every flush). */
    pruneToFraction: number;
    /** Buffered counts are written at most this long after the last observation. */
    flushDebounceMs: number;
  };
  /** The background refresh cycle (app/RefreshScheduler.ts, StatsUpdater.ts, PendingCardStore.ts). */
  refresh: {
    /** app/RefreshScheduler.ts */
    scheduler: {
      /**
       * Re-check delay after a refresh attempt that failed or found another
       * tab holding the refresh lock (visibility changes don't cut it short).
       */
      retryMs: number;
      /**
       * Backstop for one refresh / "Load older" run while holding the refresh
       * lock: past it the run is abandoned (it can no longer write the wall,
       * cursor or timestamp) and the lock is released for other tabs.
       */
      taskTimeoutMs: number;
    };
    /** app/StatsUpdater.ts */
    statsUpdater: {
      /**
       * Max API requests one refresh tick may spend on re-fetching sharer
       * statuses and re-checking pending link cards (timeline pages excluded —
       * those are bounded by `pipeline.timelineSource.maxPages`).
       */
      requestBudget: number;
      /**
       * Fraction of that budget visible tiles may claim first; the reserve gets
       * the rest (unused slots flow either way), so it always rotates forward.
       */
      visibleShare: number;
    };
    /** app/PendingCardStore.ts — link posts whose preview card wasn't generated yet. */
    pendingCards: {
      /** Max re-checks per tick (taken out of `statsUpdater.requestBudget`). */
      maxPerTick: number;
      /** Give up on a post after this many re-checks without a card. */
      maxAttempts: number;
      /** …or once it was first seen this long ago. */
      maxAgeMs: number;
      /** Upper bound on remembered posts (oldest dropped first). */
      maxEntries: number;
    };
  };
}

export const DEFAULT_CONFIG: AppConfig = {
  app: {
    userAgent:
      "FediNewsDashboard/0.1 (+https://github.com/blauertee/fedi-news-dashboard)",
  },
  extension: {
    hostOrigins: ["<all_urls>"],
  },
  auth: {
    scopes: "read write:follows write:lists",
    appName: "Fedi News Dashboard",
    appWebsite: "https://github.com/blauertee/fedi-news-dashboard",
    androidRedirectUri: "de.jakobheinrich.fedinews://oauth",
  },
  mastodon: {
    timelinePageLimit: 40,
  },
  pipeline: {
    timelineSource: {
      maxPages: 10,
      olderPagesPerClick: 2,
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
      // 1 MiB of decoded HTML holds the whole document of almost every news
      // article page (body JSON-LD included) while bounding pathological pages.
      maxBytes: 1024 * 1024,
    },
  },
  ranking: {
    K_BOOST: 2,
    BASELINE_WINDOW: 50,
    SHRINKAGE_K: 8,
    SIGMA_MIN: 0.5,
    BETA: 1,
    CONVEXITY: 2,
    SPECIFICITY_REF: 0.02,
    SPECIFICITY_EXP: 2,
    SUPPORT_K: 10,
    GATE_HIDE_EPS: 0.1,
    W_ABS: 0.5,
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
    FIRST_PAINT_FRACTION_MIN: 0.05,
    RECONCILE_INTERVAL_MIN_MS: 1000,
    REFRESH_INTERVAL_MIN_MS: 60_000,
  },
  discovery: {
    wikidata: {
      endpoint: "https://query.wikidata.org/sparql",
      timeoutMs: 45_000,
      cacheTtlMs: 7 * 24 * 60 * 60 * 1000,
      maxCandidates: 600,
      logoWidthPx: 96,
      sourceUrl: "https://www.wikidata.org/wiki/Property:P4033",
      languages: {
        de: { language: "Q188", countries: { DE: "Q183", AT: "Q40", CH: "Q39", LI: "Q347", LU: "Q32" } },
        en: {
          language: "Q1860",
          countries: { US: "Q30", GB: "Q145", CA: "Q16", AU: "Q408", NZ: "Q664", IE: "Q27" },
        },
      },
      // The full list is in public/config.json; these keep the in-code
      // fallback usable (newspaper, daily newspaper, magazine, online
      // newspaper, news website, broadcaster, public broadcaster, news agency).
      classes: {
        Q11032: "press",
        Q1110794: "press",
        Q41298: "press",
        Q1153191: "online",
        Q17232649: "online",
        Q15265344: "broadcast",
        Q1126006: "publicBroadcaster",
        Q192283: "agency",
      },
      fieldsOfWork: { Q1127717: "online" },
      satireClasses: ["Q2943864", "Q19046104", "Q111914189", "Q122754119", "Q128758"],
      excludedClasses: ["Q737498", "Q5633421", "Q1371849"],
    },
    publisherInstances: [],
    directory: {
      pageLimit: 80,
      timeoutMs: 10_000,
      cacheTtlMs: 24 * 60 * 60 * 1000,
      maxBytes: 2 * 1024 * 1024,
    },
    profiles: {
      timeoutMs: 8000,
      cacheTtlMs: 24 * 60 * 60 * 1000,
      negativeCacheTtlMs: 6 * 60 * 60 * 1000,
      maxEntries: 2000,
      concurrency: 8,
      maxBytes: 256 * 1024,
      nameMaxChars: 100,
      noteMaxChars: 2000,
    },
    privateHostSuffixes: ["local", "localhost", "internal", "intranet", "lan", "home", "corp", "private", "arpa", "fritz.box"],
    inactiveAfterDays: 90,
    newAccountDays: 90,
    resolveCacheTtlMs: 7 * 24 * 60 * 60 * 1000,
    following: {
      pageLimit: 80,
      maxPages: 10,
    },
    follow: {
      maxBatch: 20,
      maxFailuresInARow: 3,
    },
    seed: {
      maxAccounts: 20,
      statusesPerAccount: 20,
      requestBudget: 25,
    },
  },
  ui: {
    tile: {
      hotThreshold: 0.75,
      warmThreshold: 0.6,
      descriptionMaxChars: 280,
      flipDurationMs: 180,
      maxVisible: 20,
      interestBadgeThreshold: 0.05,
      menuViewportMarginPx: 8,
      menuOffsetPx: 4,
    },
    interests: {
      neutral: 0,
      levels: [-1, -0.5, 0, 0.5, 1],
      heatToneThreshold: 0.2,
    },
    settingsDialog: {
      firstPaintStepPercent: 5,
    },
    wall: {
      showMoreBatch: 12,
      autoReveal: true,
      autoRevealMarginPx: 400,
      autoRevealLimit: 68,
      atTopPx: 120,
      idleMs: 20_000,
      autoApplyWhenIdle: true,
    },
    statusBar: {
      tickMs: 30_000,
    },
    discover: {
      descriptionMaxChars: 160,
      avatarPx: 48,
      firstRunAutoOpen: true,
      reorderMs: 1000,
      reorderHoldMs: 4000,
      misclickGuardMs: 500,
    },
  },
  i18n: {
    supportedLocales: ["en-US", "de-DE"],
    defaultLocale: "en-US",
  },
  logging: {
    name: "fedi",
    minLevel: 4, // WARN
    type: "pretty",
    devMinLevel: 0, // SILLY
  },
  url: {
    trackingParams: ["utm_", "fbclid", "gclid"],
    truncateMinBreakFraction: 0.6,
  },
  cache: {
    maxItemAgeMs: 24 * 60 * 60 * 1000, // 24 hours
    backfillKeepMs: 24 * 60 * 60 * 1000, // 24 hours
  },
  learning: {
    CLICK_STEP: 0.1,
    DISMISS_DECAY: 0.6,
    CREDIT_SPLIT: 0.5,
    R0: 0.1,
  },
  net: {
    apiConcurrency: 6,
    scrapeConcurrency: 12,
    scrapePerHost: 2,
    rateLimit: {
      minRemaining: 10,
      defaultBackoffMs: 60_000,
      maxBackoffMs: 15 * 60 * 1000,
    },
    apiTimeoutMs: 15_000,
    deadlineGraceMs: 2000,
  },
  cooccurrence: {
    maxTags: 4000,
    maxPairs: 30_000,
    pruneToFraction: 0.8,
    flushDebounceMs: 2000,
  },
  refresh: {
    scheduler: {
      retryMs: 2 * 60 * 1000,
      taskTimeoutMs: 3 * 60 * 1000,
    },
    statsUpdater: {
      requestBudget: 40,
      visibleShare: 0.75,
    },
    pendingCards: {
      maxPerTick: 10,
      maxAttempts: 3,
      maxAgeMs: 30 * 60 * 1000,
      maxEntries: 200,
    },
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
