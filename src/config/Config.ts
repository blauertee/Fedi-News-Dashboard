import type {
  RankingKnobs,
  TopicKnobs,
  FeedKnobs,
  LearningKnobs,
  ProgressiveKnobs,
} from "./settings.js";
import type { SectionId } from "../domain/models.js";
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
 * One entry of the embed allowlist (`pipeline.videoResolver.embedRules`). A URL
 * — an oEmbed iframe `src`, an `og:video`/`twitter:player`/JSON-LD `embedUrl`,
 * or the shared page URL itself — is accepted when its host is in `hosts` and
 * its path + query match one of `patterns`; the player URL is then *rebuilt*
 * from `embed`, never taken over as given.
 */
export interface EmbedRule {
  /** Stable id, stored on items (`VideoInfo.rule`) and looked up again at play time. */
  id: string;
  /** Display name shown on the tile and in the player ("YouTube"). */
  provider: string;
  /**
   * Exact host names (lower-case; no suffix matching, so look-alikes such as
   * `youtube-nocookie.com.evil.tld` never pass). `["*"]` accepts any host, and
   * only together with `requires`.
   */
  hosts: string[];
  /**
   * Only for items the card identified as this platform (the oEmbed provider
   * name is in `videoResolver.peertubeProviderNames`). Required with `hosts: ["*"]`.
   */
  requires?: "peertube";
  /** RegExp sources matched against `pathname + search`; capture groups fill `{1}`, `{2}`… */
  patterns: string[];
  /** The player URL to build: `{host}` is the matched host, `{1}`… the captures. Must be https. */
  embed: string;
  /** Query parameters copied over from the matched URL when present (e.g. Vimeo's `h` for unlisted videos). */
  keepParams: string[];
  /** Added to the player URL — autoplay, since the user already pressed play; PeerTube without P2P. */
  addParams: Record<string, string>;
  /**
   * A declarativeNetRequest `urlFilter` for player requests that must carry the
   * app's Referer (`extension.embedReferer`) — YouTube refuses to play
   * ("Error 153") without one, and an extension page sends none. `""` = not needed.
   */
  refererFilter: string;
  /**
   * The player only lets web pages frame it: its CSP `frame-ancestors *`
   * covers http(s) parents, not a `chrome-extension://` page, so Chromium
   * refuses it inside the extension (Firefox doesn't hold its `moz-extension://`
   * page to it). Such players open on the site in the Chrome-family extension.
   */
  webParentsOnly?: boolean;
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
}

/** The word lists of one language, for telling languages apart and weighing words. */
export interface StoryLanguage {
  /** Function words: they identify the language and never count as shared. Umlauts written as usual. */
  stopwords: string[];
  /**
   * Everyday news words ("police", "dead", "government", weekdays, big powers).
   * They count for less and never as rare, however few items of a small pool
   * happen to use them. Compared by their first `prefixLength` letters.
   */
  commonWords: string[];
  /** Word endings to ignore ("-en", "-er"), so that inflected forms match. */
  endings: string[];
}

/** pipeline/StoryClusterer.ts — which items are obviously the same story. */
export interface StoryClustererKnobs {
  /**
   * Score (0…1) at/above which two outlets' items are the same story: the cosine
   * similarity of their words, discounted (see `scoreOf`). The one knob for
   * "stricter" or "bolder"; scripts/dev/cluster-stats.mjs shows what it does.
   */
  threshold: number;
  /**
   * The same for two items of one outlet: only near-copies, as a follow-up is
   * another story. Keep it above `certainThreshold`.
   */
  sameOutletThreshold: number;
  /** From this similarity on there is no discount, and a single shared fact in the titles is enough. */
  certainThreshold: number;
  /** Published further apart than this: never the same story. */
  windowMs: number;
  /** The same for two items of one outlet (tomorrow's forecast reads like today's). */
  sameOutletWindowMs: number;
  /**
   * Facts (a word, or a name of several words) both titles must share. Tags don't
   * help here: some outlets stuff them.
   */
  minSharedTitle: number;
  /** Rare facts both items must share. */
  minSharedRare: number;
  /**
   * Similarity counts in full from this many shared facts on, and proportionally
   * less with fewer — a rare fact counting as `rareFactWeight` facts.
   */
  enoughFacts: number;
  rareFactWeight: number;
  /** Share of the score lost by two items a whole `windowMs` apart; proportionally less if closer. */
  apartDiscount: number;
  /** A run of shared words up to this long is one name, so one fact; each word more is another. */
  nameWords: number;
  /**
   * A word is rare if at most this many items of its language in the pool have it
   * (and it isn't a common one). Keep it above the number of outlets somebody may
   * follow: on the day everybody reports one event, its words must stay rare.
   */
  rareMaxItems: number;
  /** Weigh words as if the pool had at least this many items: a tiny one says little about rarity. */
  minPoolSize: number;
  /** Cosine similarity every pair in a story must have, not only the ones that brought it together. */
  linkSimilarity: number;
  /** Most items one story takes — a safety net; a story has one article per outlet anyway. */
  maxSize: number;
  /** What a word counts for by where it stands; added up if it stands in several places. */
  titleWeight: number;
  teaserWeight: number;
  tagWeight: number;
  /** Factor on the weight of a `commonWords` word. */
  commonWordFactor: number;
  /** Words are compared by at most this many first letters, which matches related compounds. */
  prefixLength: number;
  /** An ending (`languages.*.endings`) is dropped only if at least this much of the word is left. */
  minStemLength: number;
  /** Shorter words are ignored … */
  minWordLength: number;
  /** … and so are numbers with fewer digits. */
  minDigits: number;
  /** Fewer stopwords of a language than this in an item: its language is unknown, and it stays alone. */
  minLanguageHits: number;
  /** The language needs this many times the stopwords of the runner-up. */
  languageLead: number;
  /** By BCP-47 primary language tag. Items in any other language stay alone. */
  languages: Record<string, StoryLanguage>;
  /**
   * RegExp sources, matched against lower-case text like all patterns here, for
   * titles of recurring or running formats: news in 100 seconds, live blogs,
   * podcasts, comment. They read alike every day, or cover many events at once,
   * so they stay alone.
   */
  formatPatterns: string[];
  /**
   * RegExp sources, one per kind of turn a story can take: undone ("overrides"),
   * called off, prolonged, still ahead. An article with one in its title and an
   * article that has none of the kind anywhere are not the same story, however
   * alike they read. At most 31.
   */
  turnPatterns: string[];
  /** RegExp sources for stock phrases cut out of teasers before comparing. */
  boilerplatePatterns: string[];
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
  };
  /** discovery/DirectoryProvider.ts — servers run by publishers themselves. */
  publisherInstances: PublisherInstance[];
  directory: {
    /** `limit` of one `/api/v1/directory?local=true` page (Mastodon caps at 80). */
    pageLimit: number;
    timeoutMs: number;
    /** How long a server's directory is reused before asking again. */
    cacheTtlMs: number;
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
  };
  /** No post for this many days marks an account as inactive (left out of "Follow all"). */
  inactiveAfterDays: number;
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

/**
 * ui/editionLogic.ts + app/EditionStore.ts — the front page, composed as an
 * edition: a fixed snapshot of the news pool (docs/ARCHITECTURE.md, "Editions").
 */
export interface EditionConfig {
  /** Away at least this long (ms) counts as a real break: a new edition may be composed by itself. */
  awayMs: number;
  /** …but only when the current edition is at least this old (ms). */
  minEditionAgeMs: number;
  /** …and at least this many new stories would make the page. */
  minNewForAuto: number;
  /** The update line offers new stories only from this many on. */
  minNewForLine: number;
  /**
   * The three local hours at which the morning, midday and evening part of the
   * day start, ascending. The evening lasts until the next morning.
   */
  daypartHours: number[];
  /** Away at least this long (ms) for a new part of the day to bring a new edition. */
  daypartAwayMs: number;
  /** Last successful refresh older than this (ms): refresh before composing by itself. */
  staleRefreshMs: number;
  /** …and wait at most this long (ms) for that refresh before composing with what arrived. */
  composeWaitMs: number;
  /** Unread stories of the previous top block that may stay in the new one. */
  carryOverMax: number;
  /** …if they still rank in the top (this × briefing size) by importance. */
  carryOverRankFactor: number;
  /**
   * Most of the visible page one outlet may fill (0..1). With fewer outlets than
   * that allows (three can't each stay under 25%), an equal share applies.
   */
  outletShareMax: number;
  /** …but an outlet may always have this many stories, however short the page. */
  outletMinStories: number;
  /** app/EditionStore.ts: "last seen" is written at most this often (ms). */
  lastSeenWriteMs: number;
  /** The top block: the lead and the next most important stories, not personalised. */
  briefing: {
    /** Stories in the block, lead included. */
    size: number;
    /** The caps below are relaxed only as far as needed to reach this many stories. */
    minSize: number;
    perOutletMax: number;
    /** Most stories of one section (stories without a section don't count). */
    perSectionMax: number;
    /** Sections the block covers when the pool has them. */
    minDistinctSections: number;
    /** Importance a candidate loses per story already picked from its outlet. */
    outletPenalty: number;
    /** Importance a candidate loses per story already picked from its section. */
    sectionPenalty: number;
    /** Importance decays by e^(−age/τ); τ in ms. */
    recencyTauMs: number;
    /**
     * Weight of popularity (0..1), against a base of 1 every story has: what
     * Mastodon users like is a hint, not a measure of importance.
     */
    popularityWeight: number;
    /** Weight of ln(outlets covering the story). */
    coverageWeight: number;
    /** Weight of ln(1 + posts that shared it). */
    sharerWeight: number;
  };
  /** Which story may lead the page. */
  lead: {
    /** Only stories of these sections. */
    eligibleSections: SectionId[];
    maxAgeMs: number;
    /** Importance added for the user's primary sources ("Leitquellen"), on the base of 1. */
    primarySourceBonus: number;
    /** A story covered by several outlets leads if it is within this much importance of the best one. */
    clusterPreferMargin: number;
    /** "Several outlets": at least this many. */
    clusterMinOutlets: number;
    /** Titles of recurring formats (live blogs, "in 100 Sekunden"); RegExp sources, case-insensitive. */
    formatPatterns: string[];
  };
  /** The named sections, one row each until the reader asks for more. */
  section: {
    /** The page's order, the same every day. Sections left out come last, the reader's favourite first. */
    order: SectionId[];
    /** Sections on the page at most. */
    max: number;
    /** Stories visible in a section. */
    rowSize: number;
    /** Stories one "More" adds… */
    expandSize: number;
    /** …and how often it can be pressed. */
    maxExpansions: number;
    /** With fewer stories a section isn't shown; they go to the last block. */
    minStories: number;
    /** Stories of one outlet per row (exceeded only when the row would stay short). */
    perOutletMax: number;
    /** Below the top block stories rank by score · e^(−age/τ); τ in ms. */
    recencyTauMs: number;
  };
  /** The block of videos that play in the app. */
  videos: {
    size: number;
    expandSize: number;
    maxExpansions: number;
    /** With fewer playable videos there is no block; they stay ordinary stories. */
    minStories: number;
    perOutletMax: number;
    /** Placed after this many sections. */
    afterSection: number;
  };
  /** The last block, "More news": stories without a section or from one too small to show. */
  more: {
    size: number;
    expandSize: number;
    maxExpansions: number;
  };
  /** app/EditionStore.ts — past editions, readable after the pool dropped their stories. */
  history: {
    /** Past editions kept (besides the current one). */
    max: number;
    /** Stories kept per edition. */
    maxStories: number;
    titleMaxChars: number;
    /** A longer picture address is left out; a story with a longer address isn't kept. */
    urlMaxChars: number;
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
    /**
     * platform/video/EmbedSupport.ts — the Referer the extension sets (through a
     * declarativeNetRequest session rule, only on the dashboard tab, only while
     * the player is open) on requests matching an embed rule's `refererFilter`.
     * An https URL identifying the app, as YouTube asks of embedding apps.
     */
    embedReferer: string;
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
    /**
     * How long an app registration is reused for further sign-in attempts;
     * after that signing in registers anew (Mastodon allows 5 per 10 minutes).
     */
    registrationReuseMs: number;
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
      /**
       * Video platforms by host name: a link to one of these hosts (or any of
       * its subdomains — `m.youtube.com` matches `youtube.com`) is a video, even
       * without a `video` card. Matched on the host, never as a substring.
       */
      videoHosts: string[];
    };
    /** pipeline/VideoResolver.ts — what the wall's own player may load. */
    videoResolver: {
      /** The embed allowlist; anything not matching a rule opens on the site instead. */
      embedRules: EmbedRule[];
      /** oEmbed provider names that identify a PeerTube server (for `requires: "peertube"`). */
      peertubeProviderNames: string[];
      /** File extensions of progressive video files a `<video>` element plays (lower-case). */
      fileExtensions: string[];
      /** MIME types of progressive video files (`og:video:type`, JSON-LD `encodingFormat`). */
      fileTypes: string[];
      /** URLs longer than this are ignored (a sane bound on stored/parsed values). */
      maxUrlLength: number;
      /** oEmbed snippets longer than this aren't parsed at all (real ones are a few hundred bytes). */
      maxEmbedHtmlLength: number;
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
    /** pipeline/StoryClusterer.ts */
    storyClusterer: StoryClustererKnobs;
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
      /**
       * Max length of a title made from the post text (pipeline/Pipeline.ts) —
       * a native video carries no link card, so its post text names it.
       */
      titleMaxChars: number;
    };
    /** ui/VideoPlayerDialog.ts */
    videoPlayer: {
      /**
       * No `load` from the player frame (or no playable data from a file) within
       * this long: say the video can't be shown here and offer the site instead.
       */
      loadTimeoutMs: number;
      /** The player iframe's `allow` (permissions policy). */
      iframeAllow: string;
      /** The player iframe's `sandbox` — as tight as the allowlisted players tolerate. */
      iframeSandbox: string;
      /**
       * The player iframe's `referrerpolicy`. `strict-origin` hands over the page
       * origin only (never a path), which is what YouTube needs on the dev page.
       */
      referrerPolicy: string;
      /** Aspect ratio (width / height) when the video's size is unknown. */
      defaultAspect: number;
      /** Clamp for a reported aspect ratio (portrait phone videos ~0.56). */
      minAspect: number;
      maxAspect: number;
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
    /** ui/editionLogic.ts + app/EditionStore.ts — the front page, composed as editions. */
    edition: EditionConfig;
    /** ui/WallFilterControl.ts + app/WallFilterStore.ts — All / Articles / Videos. */
    wallFilter: {
      /** The filter a device starts with ("all", "articles" or "videos"). */
      defaultFilter: string;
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
    /** app/DismissedStore.ts: how long a dismissed story is remembered (and kept away). */
    dismissedKeepMs: number;
    /** Upper bound on remembered dismissals (oldest dropped first). */
    dismissedMax: number;
  };
  /**
   * Saving the profile to a file and loading it back (app/ProfileTransfer.ts,
   * ui/ProfileTransferSection.ts, platform/files/FileTransfer.ts).
   */
  profileTransfer: {
    /** Files larger than this are refused before they are read (bytes). */
    maxFileBytes: number;
    /** Name of the saved file; `{date}` becomes the export day (YYYY-MM-DD). */
    fileName: string;
    /** Media type of the saved file, and the file picker's filter. */
    mimeType: string;
    /** After a successful load the page reloads this long after saying so (ms). */
    reloadDelayMs: number;
    /** The download's object URL is released this long after the click (ms). */
    revokeUrlDelayMs: number;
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
      /** Ceiling for that exponential backoff, and for any pause a server's reset time asks for. */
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
    /**
     * app/BackgroundRefresher.ts (+ app/BackgroundPolicy.ts) — the extension
     * background's alarm-driven refresh, so a new tab finds a fresh wall
     * without a dashboard tab having been open (Firefox build only; see
     * ext/background-firefox.ts).
     */
    background: {
      /**
       * Never refresh from the background more often than this, whatever the
       * (open-tab) refresh interval setting says — the background runs all day.
       */
      minIntervalMs: number;
      /**
       * Period of the fallback alarm (minutes). The alarm is normally set for
       * the exact due time; this repeat only covers a lost re-arm.
       */
      alarmPeriodMinutes: number;
      /** Never arm the alarm sooner than this from now (browsers clamp short alarms). */
      minAlarmDelayMs: number;
      /** Warm-up check this long after the browser starts (minutes). */
      startupDelayMinutes: number;
      /**
       * The user counts as away after this long without input (seconds;
       * `idle.queryState`). Away or screen locked: no background refresh.
       */
      idleThresholdSeconds: number;
      /**
       * While a run is in flight, make a no-op extension API call this often:
       * an idle Firefox event page is suspended after ~30 s, and only extension
       * API calls and events reset that timer (fetches don't).
       */
      keepAliveMs: number;
      /** First back-off after a failed background run (doubles per failure). */
      retryBaseMs: number;
      /** Upper bound of that back-off. */
      retryMaxMs: number;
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
    embedReferer: "https://github.com/blauertee/fedi-news-dashboard",
  },
  auth: {
    scopes: "read write:follows write:lists",
    appName: "Fedi News Dashboard",
    appWebsite: "https://github.com/blauertee/fedi-news-dashboard",
    androidRedirectUri: "de.jakobheinrich.fedinews://oauth",
    registrationReuseMs: 60 * 60 * 1000, // 1 hour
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
      videoHosts: ["youtube.com", "youtu.be", "vimeo.com", "dailymotion.com", "dai.ly"],
    },
    videoResolver: {
      embedRules: [
        {"id": "youtube", "provider": "YouTube", "hosts": ["www.youtube.com", "youtube.com", "m.youtube.com", "www.youtube-nocookie.com", "youtube-nocookie.com"], "patterns": ["^/embed/([A-Za-z0-9_-]{11})(?:\\?.*)?$", "^/watch\\?(?:.*&)?v=([A-Za-z0-9_-]{11})(?:&.*)?$", "^/shorts/([A-Za-z0-9_-]{11})(?:\\?.*)?$", "^/live/([A-Za-z0-9_-]{11})(?:\\?.*)?$"], "embed": "https://www.youtube-nocookie.com/embed/{1}", "keepParams": ["start"], "addParams": {"autoplay": "1", "rel": "0"}, "refererFilter": "|https://www.youtube-nocookie.com/embed/"},
        {"id": "youtu.be", "provider": "YouTube", "hosts": ["youtu.be"], "patterns": ["^/([A-Za-z0-9_-]{11})(?:\\?.*)?$"], "embed": "https://www.youtube-nocookie.com/embed/{1}", "keepParams": ["start"], "addParams": {"autoplay": "1", "rel": "0"}, "refererFilter": "|https://www.youtube-nocookie.com/embed/"},
        {"id": "vimeo", "provider": "Vimeo", "hosts": ["player.vimeo.com", "vimeo.com", "www.vimeo.com"], "patterns": ["^/video/(\\d{1,12})(?:\\?.*)?$", "^/(\\d{1,12})(?:\\?.*)?$"], "embed": "https://player.vimeo.com/video/{1}", "keepParams": ["h"], "addParams": {"autoplay": "1", "dnt": "1"}, "refererFilter": ""},
        {"id": "peertube", "provider": "PeerTube", "hosts": ["*"], "requires": "peertube", "patterns": ["^/videos/embed/([A-Za-z0-9-]{8,40})(?:\\?.*)?$", "^/w/([A-Za-z0-9-]{8,40})(?:\\?.*)?$", "^/videos/watch/([A-Za-z0-9-]{8,40})(?:\\?.*)?$"], "embed": "https://{host}/videos/embed/{1}", "keepParams": ["start"], "addParams": {"autoplay": "1", "p2p": "0"}, "refererFilter": ""},
        {"id": "arte", "provider": "ARTE", "hosts": ["www.arte.tv"], "patterns": ["^/embeds/([a-z]{2})/(\\d{6}-\\d{3}-[A-Z])(?:\\?.*)?$", "^/([a-z]{2})/videos/(\\d{6}-\\d{3}-[A-Z])(?:/.*)?$"], "embed": "https://www.arte.tv/embeds/{1}/{2}", "keepParams": [], "addParams": {"autoplay": "true"}, "refererFilter": ""},
        {"id": "tagesschau", "provider": "tagesschau", "hosts": ["www.tagesschau.de"], "patterns": ["^/((?:[a-z0-9-]+/)*video-\\d{1,10})~player\\.html$", "^/((?:[a-z0-9-]+/)*video-\\d{1,10})\\.html(?:\\?.*)?$"], "embed": "https://www.tagesschau.de/{1}~player.html", "keepParams": [], "addParams": {}, "refererFilter": ""},
        {"id": "ardmediathek", "provider": "ARD Mediathek", "hosts": ["www.ardmediathek.de"], "patterns": ["^/embed/([A-Za-z0-9_-]{16,200})(?:\\?.*)?$", "^/video/(?:[^/?]+/)*([A-Za-z0-9_-]{16,200})/?(?:\\?.*)?$"], "embed": "https://www.ardmediathek.de/embed/{1}", "keepParams": [], "addParams": {}, "refererFilter": "", "webParentsOnly": true},
      ],
      peertubeProviderNames: ["PeerTube"],
      fileExtensions: ["mp4", "m4v", "webm"],
      fileTypes: ["video/mp4", "video/webm"],
      maxUrlLength: 2048,
      maxEmbedHtmlLength: 8192,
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
    storyClusterer: {
      threshold: 0.2,
      sameOutletThreshold: 0.75,
      certainThreshold: 0.7,
      windowMs: 24 * 60 * 60 * 1000,
      sameOutletWindowMs: 20 * 60 * 60 * 1000,
      minSharedTitle: 2,
      minSharedRare: 1,
      nameWords: 3,
      rareMaxItems: 30,
      minPoolSize: 400,
      enoughFacts: 18,
      rareFactWeight: 4,
      apartDiscount: 0.5,
      linkSimilarity: 0.2,
      maxSize: 24,
      titleWeight: 2,
      teaserWeight: 1,
      tagWeight: 0.5,
      commonWordFactor: 0.5,
      prefixLength: 8,
      minStemLength: 4,
      minWordLength: 3,
      minDigits: 3,
      minLanguageHits: 2,
      languageLead: 1.5,
      languages: {
        de: {
          stopwords: [
            "ab", "aber", "alle", "allem", "allen", "aller", "alles", "als", "also", "am", "an",
            "andere", "anderem", "anderen", "anderer", "anderes", "ans", "auch", "auf", "aufs", "aus",
            "außer", "bei", "beim", "bereits", "besonders", "bin", "bis", "bislang", "bleiben",
            "bleibt", "da", "dabei", "dadurch", "dafür", "dagegen", "daher", "damit", "danach",
            "dann", "daran", "darauf", "daraus", "darf", "darin", "darüber", "darum", "darunter",
            "das", "dass", "davon", "davor", "dazu", "dein", "deine", "dem", "den", "denen", "denn",
            "dennoch", "der", "deren", "des", "dessen", "deshalb", "desto", "dich", "die", "dies",
            "diese", "diesem", "diesen", "dieser", "dieses", "dir", "doch", "dort", "du", "durch",
            "dürfen", "eben", "ebenso", "eigentlich", "ein", "eine", "einem", "einen", "einer",
            "eines", "einige", "einigen", "einmal", "einst", "er", "erneut", "erst", "erste",
            "ersten", "erster", "erstes", "erstmals", "es", "etwa", "etwas", "euch", "euer", "für",
            "fast", "ganz", "gar", "geben", "gegen", "gegenüber", "geht", "gehen", "gerade", "gibt",
            "gilt", "habe", "haben", "hat", "hatte", "hatten", "her", "hier", "hin", "hinter", "ich",
            "ihm", "ihn", "ihnen", "ihr", "ihre", "ihrem", "ihren", "ihrer", "im", "immer", "in",
            "indem", "ins", "ist", "ja", "je", "jede", "jedem", "jeden", "jeder", "jedes", "jedoch",
            "jetzt", "kann", "kaum", "kein", "keine", "keinem", "keinen", "keiner", "können",
            "könnte", "könnten", "kommen", "kommt", "künftig", "lassen", "lässt", "laut", "machen",
            "macht", "man", "manche", "mehr", "mein", "meine", "meisten", "mehrere", "mich", "mir",
            "mit", "mittlerweile", "möglich", "muss", "müssen", "musste", "nach", "nachdem", "neben",
            "nicht", "nichts", "nie", "noch", "nun", "nur", "ob", "obwohl", "oder", "offenbar",
            "ohne", "per", "rund", "schon", "sehr", "sei", "seien", "sein", "seine", "seinem",
            "seinen", "seiner", "seit", "selbst", "sich", "sie", "sind", "so", "sogar", "solche",
            "soll", "sollen", "sollte", "sollten", "sondern", "sowie", "später", "statt", "teils",
            "trotz", "über", "um", "und", "uns", "unser", "unsere", "unter", "viel", "viele",
            "vielen", "vom", "von", "vor", "während", "war", "waren", "warum", "was", "weder",
            "wegen", "weil", "weiter", "weitere", "weiteren", "weiterer", "weiterhin", "welche",
            "welcher", "wenig", "wenige", "weniger", "wenn", "wer", "werden", "wie", "wieder", "will",
            "wir", "wird", "wo", "wohl", "wollen", "worden", "wurde", "wurden", "zeigt", "zu",
            "zudem", "zuletzt", "zum", "zur", "zwar", "zwischen", "neu", "neue", "neuen", "neuer",
            "neues", "sagt", "sagte", "sagen", "heißt", "steht", "stehen", "jahr", "jahre", "jahren",
            "jahres", "jährige", "jährigen", "jähriger", "tag", "tage", "tagen", "heute", "gestern",
            "morgen", "montag", "dienstag", "mittwoch", "donnerstag", "freitag", "samstag", "sonntag",
            "zwei", "drei", "vier", "fünf", "sechs", "sieben", "acht", "neun", "zehn", "sieht",
            "findet", "kam", "gab", "stellt", "setzt", "hält", "nimmt", "bringt", "droht", "ruft",
            "oft", "zuvor", "haus", "mal", "gut", "lang", "lange", "große", "großen", "großer",
            "großes", "deutlich", "allerdings", "gleich", "weg", "zeit", "ende", "anfang", "teil",
          ],
          commonWords: [
            "deutschland", "bundesregierung", "bundestag", "regierung", "minister", "ministerium",
            "präsident", "kanzler", "bürgermeister", "politik", "politiker", "partei", "parlament",
            "koalition", "opposition", "demokratie", "gesetz", "reform", "wahl", "wahlkampf",
            "kommission", "gericht", "urteil", "justiz", "anwalt", "staat", "staatsanwaltschaft",
            "behörde", "polizei", "feuerwehr", "ermittlungen", "festnahme", "festgenommen",
            "verurteilt", "verdacht", "täter", "opfer", "angriff", "anschlag", "gewalt", "krieg",
            "konflikt", "militär", "armee", "soldaten", "waffen", "drohnen", "raketen", "frieden",
            "sicherheit", "verteidigung", "rüstung", "gefahr", "bedrohung", "tote", "tod",
            "gestorben", "getötet", "stirbt", "verstorben", "verletzte", "schwer", "unfall", "brand",
            "feuer", "explosion", "unglück", "katastrophe", "einsatz", "krankenhaus", "mann", "frau",
            "männer", "frauen", "kinder", "jugendliche", "menschen", "familie", "mutter", "vater",
            "personen", "bürger", "leben", "welt", "land", "länder", "landkreis", "stadt", "region",
            "straße", "europa", "eu", "usa", "amerika", "russland", "russisch", "moskau", "kreml",
            "ukraine", "kiew", "china", "israel", "gaza", "iran", "trump", "donald", "putin",
            "selenskyj", "merz", "berlin", "bayern", "sachsen", "afd", "cdu", "csu", "spd", "grüne",
            "linke", "fdp", "vereinte", "nationen", "un", "nato", "international", "national",
            "weihnachten", "heiligabend", "silvester", "neujahr", "feiertage", "winter", "sommer",
            "wetter", "schnee", "regen", "dezember", "januar", "2025", "2026", "2027", "000", "100",
            "millionen", "milliarden", "tausende", "hunderte", "prozent", "euro", "dollar", "geld",
            "kosten", "preise", "zahl", "zahlen", "mindestens", "wirtschaft", "unternehmen",
            "konzern", "firma", "handel", "industrie", "markt", "arbeit", "export", "steuern",
            "haushalt", "finanzen", "chef", "vorsitzender", "sprecher", "experten", "studie",
            "forscher", "wissenschaft", "daten", "digital", "technik", "nutzer", "künstliche",
            "intelligenz", "ki", "system", "modell", "produkt", "angebot", "verkauf", "fußball",
            "spiel", "spieler", "sieg", "niederlage", "trainer", "verein", "bundesliga", "gewinnt",
            "verliert", "sport", "film", "musik", "künstler", "schauspieler", "geschichte", "kirche",
            "gesellschaft", "sozial", "schule", "bildung", "gesundheit", "pflege", "fordert",
            "forderung", "warnt", "warnung", "kritisiert", "kritik", "erklärt", "meldet", "meldung",
            "bericht", "berichtet", "bestätigt", "kündigt", "plant", "geplant", "beschließt",
            "entscheidet", "entscheidung", "verlängert", "verlängerung", "verbietet", "verbot",
            "streit", "debatte", "druck", "proteste", "folgen", "problem", "risiko", "hoffnung",
            "sorge", "hilfe", "unterstützung", "vertrag", "verhandlungen", "gespräche", "treffen",
            "besuch", "reise", "erwartet", "gefunden", "gesucht", "vermisst", "verschärft",
            "verschiedene", "zurück", "zusammen", "gemeinsam", "öffentlich", "wichtig", "schnell",
            "besser", "rekord", "historisch", "ehemalige", "frühere", "woche", "wochen", "monate",
            "stunden", "nacht", "abend", "uhr", "beginn", "start", "informationen", "nachrichten",
            "überblick", "thema", "medien", "zeitung", "interview", "podcast", "kommentar", "analyse",
            "video", "bilder", "lesen", "zeigen", "frage", "fragen", "antwort", "grund", "gründe",
            "plan", "pläne", "idee", "ziel", "erfolg",
          ],
          endings: ["ern", "em", "en", "er", "es", "e", "n", "s"],
        },
        en: {
          stopwords: [
            "a", "about", "after", "again", "against", "all", "almost", "also", "although", "am",
            "amid", "among", "an", "and", "another", "any", "are", "around", "as", "at", "away",
            "back", "be", "because", "been", "before", "being", "below", "between", "both", "but",
            "by", "can", "could", "did", "do", "does", "doing", "down", "during", "each", "even",
            "ever", "every", "few", "first", "for", "from", "further", "get", "gets", "getting", "go",
            "goes", "going", "got", "had", "has", "have", "having", "he", "her", "here", "hers",
            "him", "his", "how", "i", "if", "in", "into", "is", "it", "its", "itself", "just", "last",
            "least", "less", "like", "likely", "made", "make", "makes", "many", "may", "me", "might",
            "more", "most", "much", "must", "my", "near", "never", "no", "nor", "not", "now", "of",
            "off", "on", "once", "one", "only", "or", "other", "others", "our", "out", "over", "own",
            "per", "put", "puts", "said", "same", "say", "saying", "says", "see", "she", "should",
            "since", "so", "some", "still", "such", "take", "takes", "than", "that", "the", "their",
            "them", "then", "there", "these", "they", "this", "those", "though", "through", "to",
            "together", "too", "toward", "towards", "two", "under", "until", "up", "upon", "us",
            "use", "used", "very", "via", "want", "wants", "was", "way", "we", "well", "were", "what",
            "when", "where", "whether", "which", "while", "who", "whom", "whose", "why", "will",
            "with", "within", "without", "would", "yet", "you", "your", "new", "year", "years", "day",
            "days", "today", "yesterday", "tomorrow", "monday", "tuesday", "wednesday", "thursday",
            "friday", "saturday", "sunday", "three", "four", "five", "six", "seven", "eight", "nine",
            "ten", "time", "times", "old", "big", "long", "part", "come", "comes", "called", "know",
            "set", "found", "making",
          ],
          commonWords: [
            "president", "minister", "ministry", "government", "governor", "officials", "authorities",
            "administration", "parliament", "congress", "senate", "party", "election", "vote",
            "campaign", "political", "politics", "democratic", "republican", "reform", "law", "legal",
            "court", "judge", "ruling", "trial", "lawyer", "sentenced", "convicted", "charged",
            "accused", "police", "officers", "investigation", "investigators", "arrested", "suspect",
            "victims", "attack", "attacks", "strike", "strikes", "violence", "war", "conflict",
            "ceasefire", "truce", "military", "army", "troops", "forces", "weapons", "missile",
            "drone", "defence", "defense", "peace", "security", "threat", "threatens", "tensions",
            "killed", "kills", "dead", "death", "deaths", "died", "deadly", "injured", "wounded",
            "shot", "shooting", "crash", "fire", "blast", "explosion", "disaster", "emergency",
            "rescue", "hospital", "health", "man", "woman", "men", "women", "children", "people",
            "family", "mother", "father", "residents", "life", "world", "country", "countries",
            "nation", "national", "state", "states", "city", "town", "region", "border", "local",
            "south", "north", "east", "west", "home", "europe", "european", "eu", "uk", "britain",
            "british", "england", "london", "united", "america", "american", "russia", "russian",
            "moscow", "kremlin", "ukraine", "ukrainian", "kyiv", "china", "chinese", "israel",
            "israeli", "gaza", "iran", "germany", "german", "france", "trump", "donald", "putin",
            "zelensky", "zelenskyy", "un", "nato", "international", "christmas", "eve", "holiday",
            "holidays", "festive", "winter", "summer", "weather", "snow", "rain", "storm", "flooding",
            "december", "january", "2025", "2026", "2027", "000", "100", "million", "billion",
            "thousands", "hundreds", "dozens", "percent", "dollars", "money", "cost", "costs",
            "price", "prices", "record", "business", "company", "companies", "firm", "market",
            "trade", "economy", "industry", "jobs", "workers", "tax", "bank", "deal", "agreement",
            "talks", "meeting", "visit", "travel", "return", "report", "reports", "reported", "warns",
            "warning", "calls", "call", "demand", "demands", "claims", "denies", "confirms",
            "announces", "announced", "expected", "plans", "plan", "launch", "launched", "ban",
            "banned", "support", "help", "leader", "leaders", "chief", "former", "boss", "spokesman",
            "experts", "study", "researchers", "scientists", "data", "technology", "tech", "ai",
            "system", "users", "online", "app", "internet", "football", "game", "match", "team",
            "player", "players", "win", "wins", "won", "season", "league", "cup", "coach", "sport",
            "sports", "film", "movie", "music", "star", "actor", "singer", "show", "history",
            "church", "school", "students", "public", "power", "week", "weeks", "month", "months",
            "hours", "morning", "night", "watch", "video", "photos", "live", "news", "story",
            "stories", "update", "explained", "inside", "look", "need", "best", "top", "high",
            "major", "large", "small", "young", "good", "future", "change", "problem", "crisis",
            "risk", "fear", "hope", "concern", "critics", "critical", "right", "rights", "group",
            "members", "service", "services", "open", "close", "start", "end", "left", "behind",
          ],
          endings: ["ing", "ed", "es", "s", "e", "y", "ies"],
        },
      },
      formatPatterns: [
        "\\+\\+\\+",
        "(?:live|news)[\\s-]?(?:blog|ticker)|\\bticker\\b|livestream|live stream",
        "^live\\b|\\blive:",
        "\\b100 (?:sekunden|seconds)\\b",
        "podcast|newsletter|\\bquiz\\b|horoskop|horoscope|kreuzworträtsel|crossword|wordle|lottozahlen",
        "^(?:tagesschau|tagesthemen|heute[ -]journal|zib)\\s*(?:\\d|vom\\b|um\\b|am\\b|[-–:|]|$)",
        "^(?:kommentar|meinung|glosse|leitartikel|opinion|comment)\\b|\\bkolumne\\b|\\bein kommentar\\b|[-–|] kommentar\\b",
        "\\blage am (?:morgen|mittag|abend)\\b|\\bam (?:morgen|abend):|was (?:heute |jetzt )?wichtig (?:ist|wird|war)|nachrichtenüberblick|(?:morning|evening) briefing|^ki-update\\b",
        "\\bbilder (?:des tages|des jahres|der woche)\\b|\\bin pictures\\b|\\bphotos of (?:the|20\\d\\d)\\b",
        "^(?:das )?wetter\\b|wettervorhersage|wetteraussichten|weather forecast",
        "jahresrückblick|year in review|^best of\\b",
      ],
      turnPatterns: [
        "überstimm|\\bkipp|gekippt|aufgehoben|\\bhebt .* auf\\b|widerruf|overrid|overrul|overturn|\\brevers|\\blift(?:s|ed)\\b",
        "abgesagt|zurückgezogen|\\bzieht .* zurück\\b|stopp(?:t|en)\\b|scheiter|abgelehnt|\\blehnt .* ab\\b|\\bcancel|scrapp|withdr[ae]w|\\bcalls? off\\b|\\breject",
        "\\bverlänger|\\bextend",
        "\\bwomöglich vor\\b|\\bvor (?:der |dem )?(?:entscheidung|urteil|abstimmung)\\b|\\bentscheide[nt] heute\\b|\\bmögliches urteil\\b|\\b(?:ahead of|before) (?:the )?(?:vote|decision|ruling|verdict)\\b",
      ],
      boilerplatePatterns: [
        "hier finden sie informationen zu dem thema[^.]*\\.",
        "\\blesen sie (?:jetzt|mehr|hier)\\b",
        "\\bmehr \\.\\.\\.|\\bmehr\\.\\.\\.",
      ],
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
    },
    publisherInstances: [],
    directory: {
      pageLimit: 80,
      timeoutMs: 10_000,
      cacheTtlMs: 24 * 60 * 60 * 1000,
    },
    profiles: {
      timeoutMs: 8000,
      cacheTtlMs: 24 * 60 * 60 * 1000,
      negativeCacheTtlMs: 6 * 60 * 60 * 1000,
      maxEntries: 2000,
    },
    inactiveAfterDays: 90,
    resolveCacheTtlMs: 7 * 24 * 60 * 60 * 1000,
    following: {
      pageLimit: 80,
      maxPages: 10,
    },
    follow: {
      maxBatch: 20,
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
      titleMaxChars: 120,
    },
    videoPlayer: {
      loadTimeoutMs: 20_000,
      iframeAllow: "autoplay; encrypted-media; picture-in-picture; fullscreen",
      iframeSandbox: "allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox",
      referrerPolicy: "strict-origin",
      defaultAspect: 16 / 9,
      minAspect: 0.5,
      maxAspect: 2.4,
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
    edition: {
      awayMs: 30 * 60 * 1000,
      minEditionAgeMs: 45 * 60 * 1000,
      minNewForAuto: 3,
      minNewForLine: 3,
      daypartHours: [5, 11, 17],
      daypartAwayMs: 10 * 60 * 1000,
      staleRefreshMs: 60 * 60 * 1000,
      composeWaitMs: 12_000,
      carryOverMax: 3,
      carryOverRankFactor: 2,
      outletShareMax: 0.25,
      outletMinStories: 4,
      lastSeenWriteMs: 60 * 1000,
      briefing: {
        size: 7,
        minSize: 4,
        perOutletMax: 2,
        perSectionMax: 3,
        minDistinctSections: 3,
        outletPenalty: 0.1,
        sectionPenalty: 0.05,
        recencyTauMs: 16 * 60 * 60 * 1000,
        popularityWeight: 0.3,
        coverageWeight: 0.25,
        sharerWeight: 0.1,
      },
      lead: {
        eligibleSections: ["germany", "world", "economy", "region"],
        maxAgeMs: 12 * 60 * 60 * 1000,
        primarySourceBonus: 0.3,
        clusterPreferMargin: 0.1,
        clusterMinOutlets: 2,
        formatPatterns: [
          "\\bin 100 sekunden\\b",
          "\\blive-?(blog|ticker)\\b",
          "\\bnews-?(blog|ticker)\\b",
          "^\\s*\\+\\+\\+",
          "^die lage\\b",
          "^(tagesschau|tagesthemen|heute journal)\\b",
          "podcast",
          "\\bnewsletter\\b",
          "\\bquiz\\b",
        ],
      },
      section: {
        order: ["germany", "world", "region", "economy", "science", "culture", "sport"],
        max: 7,
        rowSize: 3,
        expandSize: 3,
        maxExpansions: 2,
        minStories: 3,
        perOutletMax: 2,
        recencyTauMs: 24 * 60 * 60 * 1000,
      },
      videos: {
        size: 3,
        expandSize: 3,
        maxExpansions: 1,
        minStories: 2,
        perOutletMax: 2,
        afterSection: 2,
      },
      more: {
        size: 9,
        expandSize: 6,
        maxExpansions: 2,
      },
      history: {
        max: 6,
        maxStories: 40,
        titleMaxChars: 200,
        urlMaxChars: 1024,
      },
    },
    wallFilter: {
      defaultFilter: "all",
    },
    statusBar: {
      tickMs: 30_000,
    },
    discover: {
      descriptionMaxChars: 160,
      avatarPx: 48,
      firstRunAutoOpen: true,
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
    dismissedKeepMs: 14 * 24 * 60 * 60 * 1000, // 14 days
    dismissedMax: 1000,
  },
  profileTransfer: {
    maxFileBytes: 8 * 1024 * 1024,
    fileName: "fedi-news-settings-{date}.json",
    mimeType: "application/json",
    reloadDelayMs: 1500,
    revokeUrlDelayMs: 10_000,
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
    background: {
      minIntervalMs: 10 * 60 * 1000,
      alarmPeriodMinutes: 30,
      minAlarmDelayMs: 60 * 1000,
      startupDelayMinutes: 2,
      idleThresholdSeconds: 15 * 60,
      keepAliveMs: 20 * 1000,
      retryBaseMs: 5 * 60 * 1000,
      retryMaxMs: 60 * 60 * 1000,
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
