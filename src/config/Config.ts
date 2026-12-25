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

/** A ready-made shortcut the editor offers with one click. */
export interface ShortcutSuggestion {
  label: string;
  url: string;
}

/** One short daily news video the start page can pin (startpage/clip). */
export interface DailyClipConfig {
  /** Stable id: stored as the user's choice (PROFILE `dailyClip`). */
  id: string;
  /** The outlet, as shown with the clip ("tagesschau"). */
  sourceName: string;
  /** The programme, shown where the clip is offered. */
  title: string;
  /** The outlet's own podcast feed (RSS 2.0 with a video `enclosure`). */
  feedUrl: string;
  /** The programme's page — where "watch on the site" goes if an entry has no page of its own. */
  homeUrl: string;
  /** The outlet's terms for its feeds, linked where the clip is switched on. */
  termsUrl: string;
  /** RegExp source (case-insensitive) an entry's title must match. */
  titlePattern: string;
  /** Offered when the wall has stories from one of these domains… */
  outletDomains: string[];
  /** …or the user follows one of these accounts (`user@server`, lower-case). */
  outletAccts: string[];
}

/** startpage/* — the jobs of a browser start page: shortcuts, weather, the daily clip. */
export interface StartPageConfig {
  /** startpage/ShortcutStore.ts + startpage/shortcuts.ts — "My pages". */
  shortcuts: {
    maxShortcuts: number;
    maxLabelChars: number;
    maxUrlChars: number;
    /** The tile's own symbol: an emoji or initials, at most this many characters as a reader counts them. */
    maxSymbolChars: number;
    /** startpage/SiteIcon.ts — the site's own icon, fetched once when a page is added. */
    icon: {
      timeoutMs: number;
      /** How much of the site's page is read to find its icon (bytes). */
      maxPageBytes: number;
      /** Icons larger than this are ignored (bytes); the tile shows its initial instead. */
      maxIconBytes: number;
    };
    /** One-click suggestions in the editor, by primary language tag. */
    suggestions: Record<string, ShortcutSuggestion[]>;
  };
  /** startpage/weather/* */
  weather: {
    /** Open-Meteo's forecast endpoint. */
    forecastUrl: string;
    /** Open-Meteo's place search, asked only when a town is looked up in Settings. */
    geocodingUrl: string;
    /** The page the attribution must link to (CC BY 4.0, open-meteo.com/en/licence). */
    attributionUrl: string;
    timeoutMs: number;
    /** Coordinates are rounded to this grid (degrees, ~11 km) before they are stored or sent. */
    gridDegrees: number;
    /** A forecast is reused for this long. */
    cacheTtlMs: number;
    /** After a failed attempt, wait this long before asking again. */
    negativeCacheTtlMs: number;
    forecastDays: number;
    /** Matches offered for a town name. */
    maxPlaces: number;
    minQueryChars: number;
    maxNameChars: number;
  };
  /** startpage/clip/* */
  dailyClip: {
    /** The feed is asked at most this often. */
    minRefreshMs: number;
    /** After a failed attempt, wait this long before asking again. */
    negativeCacheTtlMs: number;
    /** An edition older than this is no longer shown. */
    maxAgeMs: number;
    timeoutMs: number;
    /** At most this much of the feed is read (bytes). */
    maxFeedBytes: number;
    /** Width (px) of the still asked for — the feed's own is 3000 px. */
    posterWidthPx: number;
    /** A still larger than this isn't kept for display without a request (bytes). */
    maxPosterBytes: number;
    clips: DailyClipConfig[];
  };
  /** ui/plainStatus.ts — messages for the person reading, not for a technician. */
  plainStatus: {
    /** A server or network hiccup is mentioned only once nothing new has come for this long (ms). */
    quietMs: number;
    /** …and the helper is suggested only after this long (ms). */
    askHelperAfterMs: number;
    maxHelperNameChars: number;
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
     * YouTube's format for an app without a web address of its own: https plus
     * an identifier of the app. It names the app only — no person, no account,
     * no repository — and belongs to no website (a name without a dot).
     */
    embedReferer: string;
    /**
     * platform/open/ReaderOpener.ts (Firefox desktop only) — after an article
     * opened in the browser's reader view, its page is read once more to see
     * whether the reader has anything to show; if not, the tab goes to the
     * normal page.
     */
    readerView: {
      checkTimeoutMs: number;
      /** At most this much of the page is read for the check (bytes). */
      checkMaxBytes: number;
      /** Fewer characters of running text than this: not an article for the reader. */
      minTextChars: number;
      /** Paragraphs shorter than this (captions, teasers, buttons) don't count as running text. */
      minParagraphChars: number;
    };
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
      /**
       * A cold load and a refresh fetch at most this much of the most recent
       * timeline before anything is shown (less if the time span setting is
       * shorter); the rest of the span follows in steps (`refresh.poolBackfill`).
       */
      recentWindowMs: number;
      /** Hard cap on the pages of one such fetch, so an idle feed can't page forever. */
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
      /** A JSON-LD headline longer than this gives way to `og:title` (some sites put the teaser there). */
      headlineMaxChars: number;
      /** `<meta>` names/properties that carry the page's section. */
      sectionMetaNames: string[];
      /**
       * RegExp sources for addresses of cookie-consent pages. A site that answers
       * with one instead of the article (derstandard.at does for every visitor
       * without its cookies) told us nothing: the item keeps what its card says
       * rather than being pruned as "not an article".
       */
      consentUrlPatterns: string[];
      /**
       * Hard cap (bytes) on how much of an article page is downloaded and
       * DOM-parsed. The read also stops early once `</head>` plus a usable
       * JSON-LD article node is in hand (see `MetadataEnricher`).
       */
      maxBytes: number;
    };
    /** pipeline/statusLinks.ts — posts without a preview card: their link, headline and teaser. */
    statusLinks: {
      /** Post bodies are scanned up to this many characters (a bound for hostile input). */
      maxContentLength: number;
      /** Links longer than this are ignored. */
      maxUrlLength: number;
      /** Hosts (and their subdomains) that never hold an outlet's article: app stores, social networks, payment. */
      ignoredHosts: string[];
      /** RegExp sources for paths of Fediverse profiles and posts, on any server. */
      fediversePathPatterns: string[];
      /** RegExp source for an outlet's own appeals: donations, subscriptions, shop, newsletter. */
      ignoredPathPattern: string;
      /** RegExp source an article's path matches — asked when the page couldn't be read. */
      articlePathPattern: string;
      /** A post line of at least/at most this many characters can be a provisional headline… */
      titleMinChars: number;
      titleMaxChars: number;
      /** …if it has at least this many words. A shorter line above it is its place name ("Ladenburg"). */
      titleMinWords: number;
      /** RegExp source for subscription marks outlets put before a headline ("(HZ+)", "€"). */
      leadingMarksPattern: string;
    };
    /**
     * pipeline/stages/SectionClassifier.ts — the words that name a front-page
     * section. Labels are compared folded: lower case, umlauts written out,
     * everything but letters and digits a hyphen ("Köln" = "koeln", "Science &
     * Environment" = "science-environment").
     */
    sectionClassifier: {
      /** Labels (page sections, breadcrumbs, URL directories) of each section. */
      aliases: Record<SectionId, string[]>;
      /** Labels that cover domestic and foreign politics alike; settled by the hints below. */
      politicsLabels: string[];
      /**
       * Labels for everything between crime, accidents and society ("Panorama"):
       * `culture`, unless the headline is about a place abroad — or the outlet is
       * a regional one.
       */
      mixedLabels: string[];
      /** Countries and world regions: as a label or tag they mean `world`. */
      foreignPlaces: string[];
      /** German states, cities and districts: as a label they mean `region`. */
      germanRegions: string[];
      /** Words in tags/headline that make a "Politik" story foreign, besides `foreignPlaces`. */
      worldHints: string[];
      /** Words in tags/headline that make it domestic, besides `germanRegions`. */
      germanyHints: string[];
      /** Tags and headline words that name a section when the page and the outlet don't. */
      tagHints: Record<SectionId, string[]>;
      /** Top-level domains of outlets from other countries: their domestic news is `world`. */
      foreignTlds: string[];
    };
    /** pipeline/stages/StoryFlagger.ts — opinion, satire, paywalled, live. RegExp sources are matched case-insensitively. */
    storyFlagger: {
      /** JSON-LD @types of opinion pieces. */
      opinionLdTypes: string[];
      /** Section labels / URL directories (folded, as in `sectionClassifier`) of opinion pieces. */
      opinionLabels: string[];
      opinionTitlePatterns: string[];
      /** Section labels of a page's own satire column. */
      satireLabels: string[];
      liveLdTypes: string[];
      liveLabels: string[];
      /** Headlines of live blogs, tickers and recurring formats. */
      liveTitlePatterns: string[];
      /** Outlets whose pages declare every story closed (`isAccessibleForFree: false`), free ones included. */
      paywallClaimIgnoredHosts: string[];
      /** A publisher's own mark for subscriber stories in its page source, by host. */
      paywallPageMarkers: { host: string; pattern: string }[];
      /** URLs publishers use for subscriber stories only. */
      paywallUrlPatterns: string[];
      /** Marks outlets put on subscriber stories in their posts. */
      paywallPostPatterns: string[];
    };
    /**
     * Outlets with a special role, as ids: an account (`user@instance`) or a
     * website's domain (its subdomains included) — see pipeline/outletIdentity.ts.
     * The user's own lists (app/OutletListStore.ts, PROFILE) add to them.
     */
    outlets: {
      /** Regional outlets: their stories without a section of their own are `region`. */
      regional: string[];
      /** The section of an outlet's stories that name none. */
      sections: Record<string, SectionId>;
      /** Satire outlets. */
      satire: string[];
      /** Entries one of the user's lists can hold. */
      maxListEntries: number;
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
       * this long: offer the site as well. The player keeps loading.
       */
      loadTimeoutMs: number;
      /** The player iframe's `allow` (permissions policy). */
      iframeAllow: string;
      /** The player iframe's `sandbox` — as tight as the allowlisted players tolerate. */
      iframeSandbox: string;
      /**
       * `allow` / `sandbox` for a player on a host nobody vetted (a rule with
       * `hosts: ["*"]`: any site can call itself PeerTube). No pop-ups — the
       * dialog has its own way to the site — and no DRM.
       */
      anyHostIframeAllow: string;
      anyHostIframeSandbox: string;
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
      /**
       * ui/watchQueue.ts — in a queue the user started ("Watch all"), the next
       * video is announced this long, with a Stop button, before it plays (ms).
       */
      queueGapMs: number;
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
    /** Link shorteners: such a link stands for the page it redirects to. */
    shortenerHosts: string[];
    /** `truncate` cuts at the last space only if it falls past this fraction of max. */
    truncateMinBreakFraction: number;
  };
  /** app/WallCacheStore.ts */
  cache: {
    /**
     * Tiles whose source post is older than this are dropped from the wall. With
     * `feed.MIN_TIME_WINDOW_MS` (what is fetched back to) it bounds the pool:
     * 24 hours after a cold load, growing to 36 as refreshes add to it.
     */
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
    /** A loaded topic tree nested deeper than this is flattened (it regroups itself). */
    maxTopicDepth: number;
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
  /** startpage/* */
  startPage: StartPageConfig;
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
      /**
       * Staleness counts from a post age of at least this (ms), so a post read
       * seconds after it appeared doesn't claim every tick.
       */
      minPostAgeMs: number;
    };
    /**
     * app/RefreshCycle.ts `fillPool` — completing the wall's time span
     * (`feed.MIN_TIME_WINDOW_MS`) after the most recent stories are up: on a
     * cold load, and when a refresh couldn't cover everything posted since the
     * last one.
     */
    poolBackfill: {
      /** Timeline pages per step; each step's stories are saved and shown before the next. */
      pagesPerStep: number;
      /** Timeline pages one run may fetch; what is missing then follows with the next refresh. */
      maxPagesPerRun: number;
      /** No new step starts this long after the run began (must stay well under `scheduler.taskTimeoutMs`). */
      maxRunMs: number;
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
       * (open-tab) refresh interval setting says — the background runs all day,
       * and a tab that opens in between refreshes itself when that is due.
       */
      minIntervalMs: number;
      /**
       * `statsUpdater.requestBudget` for a background run: smaller, since nobody
       * is looking at the like counts it spends most of it on.
       */
      requestBudget: number;
      /**
       * Of that budget, at most this many requests go to timeline pages that
       * complete the wall's time span (`poolBackfill`) — only when some of it is
       * missing. The next run, or the next tab, continues.
       */
      backfillPages: number;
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
       * `idle.queryState`). Away: no background refresh. (Firefox reports no
       * "locked" state; a locked screen counts as away once this time is up.)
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
    embedReferer: "https://fedi-news-dashboard/",
    readerView: {
      checkTimeoutMs: 10_000,
      checkMaxBytes: 1024 * 1024,
      minTextChars: 600,
      minParagraphChars: 40,
    },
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
      recentWindowMs: 3 * 60 * 60 * 1000, // 3 hours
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
      headlineMaxChars: 140,
      sectionMetaNames: ["article:section", "og:article:section", "parsely-section", "section", "sections"],
      consentUrlPatterns: ["^https://[^/]+/consent/", "^https://consent\\.", "^https://[^/]+/zustimmung"],
      // 1 MiB of decoded HTML holds the whole document of almost every news
      // article page (body JSON-LD included) while bounding pathological pages.
      maxBytes: 1024 * 1024,
    },
    statusLinks: {
      maxContentLength: 20000,
      maxUrlLength: 2048,
      ignoredHosts: [
        "facebook.com", "instagram.com", "threads.net", "threads.com", "x.com", "twitter.com",
        "bsky.app", "tiktok.com", "t.me", "whatsapp.com", "wa.me", "linkedin.com", "xing.com",
        "pinterest.com", "apps.apple.com", "play.google.com", "podcasts.apple.com",
        "open.spotify.com", "steadyhq.com", "patreon.com", "ko-fi.com", "paypal.com", "paypal.me",
        "betterplace.org", "linktr.ee", "flipboard.com", "amazon.de", "amazon.com", "amzn.to",
      ],
      fediversePathPatterns: [
        "^/@[^/]+(?:/\\d+)?/?$",
        "^/users/[^/]+(?:/statuses/\\d+)?/?$",
        "^/(?:notice|objects|notes|activities)/[A-Za-z0-9-]+/?$",
        "^/p/[^/]+/\\d+/?$",
        "^/(?:post|comment)/\\d+/?$",
        "^/(?:c|u)/[^/]+/?$",
      ],
      ignoredPathPattern: "/(?:spenden?|spendenaktion|donate|donations?|unterstuetzen|abo|abos|abonnement|abonnieren|subscribe|subscriptions?|newsletter|shop|gewinnspiele?|impressum)(?:\\.\\w+)?(?:/|$)|(?:geschenk|jahres|probe|[/-])abo(?:[-./]|$)|gift-subscription",
      articlePathPattern: "\\d{4,}|[^/-]+-[^/-]+-[^/-]+",
      titleMinChars: 20,
      titleMaxChars: 140,
      titleMinWords: 3,
      leadingMarksPattern: "^\\s*(?:\\([A-ZÄÖÜ]{2,4}\\+\\)|\\+\\+|€)\\s*",
    },
    // The full word lists are in public/config.json; these keep the in-code fallback usable.
    sectionClassifier: {
      aliases: {
        germany: ["inland", "innenpolitik", "deutschland"],
        world: ["ausland", "international", "welt", "world"],
        region: ["region", "regional", "lokales", "local"],
        economy: ["wirtschaft", "finanzen", "business"],
        science: ["wissen", "wissenschaft", "gesundheit", "digital", "science", "technology"],
        culture: ["kultur", "culture"],
        sport: ["sport", "fussball", "sports"],
      },
      politicsLabels: ["politik", "politics"],
      mixedLabels: ["panorama", "gesellschaft"],
      foreignPlaces: ["usa", "ukraine", "russland", "israel", "china"],
      germanRegions: ["bayern", "berlin", "hamburg"],
      worldHints: ["us", "trump", "putin", "eu", "nato"],
      germanyHints: ["bundestag", "bundesregierung", "bundeskanzler", "deutschland"],
      tagHints: {
        germany: ["bundestag"],
        world: ["nato"],
        region: [],
        economy: ["wirtschaft"],
        science: ["wissenschaft"],
        culture: ["kultur"],
        sport: ["sport", "bundesliga"],
      },
      foreignTlds: ["at", "ch"],
    },
    storyFlagger: {
      opinionLdTypes: ["OpinionNewsArticle"],
      opinionLabels: [
        "meinung", "meinungen", "kommentar", "kommentare", "kommentar-der-anderen", "kolumne",
        "kolumnen", "gastkommentar", "gastbeitrag", "leitartikel", "glosse", "debatte",
        "standpunkt", "essay", "opinion", "opinions", "comment", "commentisfree", "columnists",
        "columns", "editorial", "editorials", "op-ed",
      ],
      opinionTitlePatterns: [
        "^(?:kommentar|kolumne|leitartikel|gastkommentar|gastbeitrag|glosse|meinung|opinion|editorial)\\s*(?::|\\||–|-\\s)",
        "\\((?:kommentar|kolumne|glosse)\\)\\s*$",
        "\\|\\s*(?:kommentar|kolumne|opinion)\\s*$",
      ],
      satireLabels: ["satire", "glosse-satire", "satire-und-kabarett"],
      liveLdTypes: ["LiveBlogPosting"],
      liveLabels: [
        "liveblog", "live-blog", "liveticker", "live-ticker", "newsblog", "newsticker",
        "live-updates",
      ],
      liveTitlePatterns: [
        "\\b(?:live-?\\s?blog|news-?\\s?blog|live-?\\s?ticker|news-?\\s?ticker|live updates?)\\b",
        "\\+\\+\\+",
        "^live\\s*[:|+–]",
        "\\btagesschau\\b.*\\b(?:in 100 sekunden|\\d{1,2}(?::\\d{2})? uhr)\\b",
        "\\bheute(?:[ -](?:journal|xpress))?\\s+(?:vom\\s+\\d|\\d{1,2}:\\d{2} uhr)",
        "\\bdie lage (?:am|zum) \\p{L}+",
        "\\b(?:news kompakt|nachrichten kompakt|kurz informiert|news des tages|das wichtigste (?:am|vom|des) \\p{L}+|der tag im überblick)\\b",
      ],
      paywallClaimIgnoredHosts: ["spiegel.de"],
      paywallPageMarkers: [{ host: "spiegel.de", pattern: "\"paywall\":\\{\"attributes\":\\{[^}]*\"is_active\":true",}],
      paywallUrlPatterns: [
        "^https://www\\.welt\\.de/(?:[^?#]*/)?plus[0-9a-f]{9,}/",
        "^https://www\\.heise\\.de/(?:[^?#]*/)?heiseplus/",
        "^https://[^/]+/plus/[^?#]+",
      ],
      paywallPostPatterns: ["\\([A-ZÄÖÜ]{2,4}\\+\\)", "(?:^|\\s)€\\s*(?:$|https?:)"],
    },
    outlets: {
      regional: [],
      sections: {},
      satire: ["der-postillon.com", "titanic-magazin.de", "theonion.com"],
      maxListEntries: 500,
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
    MIN_TIME_WINDOW_MS: 24 * 60 * 60 * 1000, // 24 hours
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
      titleMaxChars: 120,
    },
    videoPlayer: {
      loadTimeoutMs: 20_000,
      iframeAllow: "autoplay; encrypted-media; picture-in-picture; fullscreen",
      iframeSandbox: "allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox",
      anyHostIframeAllow: "autoplay; picture-in-picture; fullscreen",
      anyHostIframeSandbox: "allow-scripts allow-same-origin",
      referrerPolicy: "strict-origin",
      defaultAspect: 16 / 9,
      minAspect: 0.5,
      maxAspect: 2.4,
      queueGapMs: 5000,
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
    trackingParams: ["utm_", "at_", "fbclid", "gclid", "wt_mc", "ref", "dmcid", "c_src", "c_src2"],
    shortenerHosts: [
      "dlvr.it", "bit.ly", "t1p.de", "ebx.sh", "trib.al", "spr.ly", "ow.ly", "buff.ly",
      "tinyurl.com", "is.gd", "lnkd.in", "t.co", "flip.it",
    ],
    truncateMinBreakFraction: 0.6,
  },
  cache: {
    maxItemAgeMs: 36 * 60 * 60 * 1000, // 36 hours
    backfillKeepMs: 24 * 60 * 60 * 1000, // 24 hours
    dismissedKeepMs: 14 * 24 * 60 * 60 * 1000, // 14 days
    dismissedMax: 1000,
  },
  profileTransfer: {
    maxFileBytes: 8 * 1024 * 1024,
    maxTopicDepth: 100,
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
  startPage: {
    shortcuts: {
      maxShortcuts: 8,
      maxLabelChars: 24,
      maxUrlChars: 2048,
      maxSymbolChars: 2,
      icon: {
        timeoutMs: 15000,
        maxPageBytes: 256 * 1024,
        maxIconBytes: 32 * 1024,
      },
      suggestions: {
        de: [
          { label: "ARD Mediathek", url: "https://www.ardmediathek.de/" },
          { label: "ZDF", url: "https://www.zdf.de/" },
          { label: "Wikipedia", url: "https://de.wikipedia.org/" },
          { label: "Deutsche Bahn", url: "https://www.bahn.de/" },
        ],
        en: [
          { label: "Wikipedia", url: "https://en.wikipedia.org/" },
          { label: "BBC iPlayer", url: "https://www.bbc.co.uk/iplayer" },
        ],
      },
    },
    weather: {
      forecastUrl: "https://api.open-meteo.com/v1/forecast",
      geocodingUrl: "https://geocoding-api.open-meteo.com/v1/search",
      attributionUrl: "https://open-meteo.com/",
      timeoutMs: 15000,
      gridDegrees: 0.1,
      cacheTtlMs: 2 * 60 * 60 * 1000,
      negativeCacheTtlMs: 30 * 60 * 1000,
      forecastDays: 3,
      maxPlaces: 5,
      minQueryChars: 2,
      maxNameChars: 80,
    },
    dailyClip: {
      minRefreshMs: 30 * 60 * 1000,
      negativeCacheTtlMs: 30 * 60 * 1000,
      maxAgeMs: 36 * 60 * 60 * 1000,
      timeoutMs: 15000,
      maxFeedBytes: 64 * 1024,
      posterWidthPx: 512,
      maxPosterBytes: 80 * 1024,
      clips: [
        {
          id: "tagesschau100",
          sourceName: "tagesschau",
          title: "tagesschau in 100 Sekunden",
          feedUrl: "https://www.tagesschau.de/multimedia/sendung/tagesschau_in_100_sekunden/podcast-ts100-video-100~podcast.xml",
          homeUrl: "https://www.tagesschau.de/multimedia/sendung/tagesschau_in_100_sekunden",
          termsUrl: "https://www.tagesschau.de/infoservices/rssfeeds",
          titlePattern: "^tagesschau in 100 Sekunden",
          outletDomains: ["tagesschau.de"],
          outletAccts: ["tagesschau@ard.social"],
        },
        {
          id: "tagesschau20",
          sourceName: "tagesschau",
          title: "tagesschau, 20 Uhr",
          feedUrl: "https://www.tagesschau.de/multimedia/sendung/tagesschau_20_uhr/podcast-ts2000-video-100~podcast.xml",
          homeUrl: "https://www.tagesschau.de/multimedia/sendung/tagesschau_20_uhr",
          termsUrl: "https://www.tagesschau.de/infoservices/rssfeeds",
          titlePattern: "^tagesschau 20:00 Uhr",
          outletDomains: ["tagesschau.de"],
          outletAccts: ["tagesschau@ard.social"],
        },
      ],
    },
    plainStatus: {
      quietMs: 3 * 60 * 60 * 1000,
      askHelperAfterMs: 24 * 60 * 60 * 1000,
      maxHelperNameChars: 40,
    },
  },
  refresh: {
    scheduler: {
      retryMs: 2 * 60 * 1000,
      taskTimeoutMs: 3 * 60 * 1000,
    },
    statsUpdater: {
      requestBudget: 40,
      visibleShare: 0.75,
      minPostAgeMs: 5 * 60 * 1000,
    },
    poolBackfill: {
      pagesPerStep: 2,
      maxPagesPerRun: 12,
      maxRunMs: 100_000,
    },
    pendingCards: {
      maxPerTick: 10,
      maxAttempts: 3,
      maxAgeMs: 30 * 60 * 1000,
      maxEntries: 200,
    },
    background: {
      minIntervalMs: 30 * 60 * 1000,
      requestBudget: 13,
      backfillPages: 6,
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
