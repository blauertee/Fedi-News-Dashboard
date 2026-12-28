import type { ReadoutSpec } from "../explain/readout.js";
import type {
  RankingKnobs,
  FeedKnobs,
  LearningKnobs,
  ProgressiveKnobs,
} from "./settings.js";
import { DEFAULT_TOPICS, type TopicsConfig } from "./topicsConfig.js";
import { DEFAULT_HASHTAGS, type HashtagFollowConfig } from "./hashtagConfig.js";
import { DEFAULT_LANGUAGE, type LanguageConfig } from "./languageConfig.js";
import { DEFAULT_REGION, type RegionConfig } from "./regionConfig.js";
import { DEFAULT_SOURCES, type SourcesConfig } from "./sourcesConfig.js";
import { DEFAULT_PHONE, DEFAULT_READER, type PhoneConfig, type ReaderConfig } from "./readerConfig.js";
import type { RubricId, StoryForm } from "../domain/models.js";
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

/** app/SettingsStore.ts: the user's own refresh interval and its lower bound. */
export interface ProgressiveConfig extends ProgressiveKnobs {
  /** Lower clamp for a non-zero REFRESH_INTERVAL_MS. */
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
  /** Display name shown in the player ("YouTube"). */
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
  /**
   * RegExp source finding the places a headline names ("in Hamburg", "bei
   * Kassel"), matched against it as written; the first group is the place.
   * What else it catches ("in Hackfleisch") tells two events apart as well.
   */
  placePattern: string;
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
  /** From this similarity on there is no discount, and titles in mostly the same words are as good as several shared facts. */
  certainThreshold: number;
  /** Published further apart than this: never the same story. */
  windowMs: number;
  /** The same for two items of one outlet (tomorrow's forecast reads like today's). */
  sameOutletWindowMs: number;
  /** Same outlet, headline and teaser word for word: one article under two addresses — if the headline has this many words of its own, without the name of a recurring format. */
  copyMinTitleWords: number;
  /**
   * Facts (a word, or a name of several words) both titles must share. Tags don't
   * help here: some outlets stuff them.
   */
  minSharedTitle: number;
  /** …or just one, if the items are at least this similar and share at least this many rare facts. */
  oneFactSimilarity: number;
  oneFactRare: number;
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
  /**
   * Two headlines with at least this share of their words in common are worded
   * the same. If each still has a name of its own, they are about the same kind
   * of event elsewhere, not about one event (`elsewhere`).
   */
  sameWordingShare: number;
  /** Most items one story takes — a safety net; a story has one article per outlet anyway. */
  maxSize: number;
  /** In a page being looked at, matching a pool pauses after this long (ms) to let the browser react. */
  sliceMs: number;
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
  /**
   * RegExp source for the kicker in front of a headline ("Handball: …"), matched
   * against the title as written. Outlets word it as they like, so different ones
   * say nothing.
   */
  kickerPattern: string;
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
    /** Accounts looked up at once — below `net.scrapeConcurrency`, so the pool's own page fetches still get through. */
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
  /** app/SourceSeeder.ts — filling the pool from newly followed accounts' recent posts. */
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
  /** app/patiently.ts: without any connection, ask again after this pause (ms) while waiting… */
  composeRetryMs: number;
  /** …at most this many times. */
  composeRetries: number;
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
  /**
   * An article older than this (ms), by its own date where its page gives one, else by the post's, is no news of the day, however fresh the post: it waits behind the line
   * at the end of its section, says its date, and is never on the overview, a big picture or among the videos.
   */
  oldAfterMs: number;
  /** What a section has beyond the stories it shows waits behind a line — unless it is fewer than this: then they are shown, too. */
  restMin: number;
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
    /** A story loses no importance in its first hours (ms): what matters at noon was often reported in the morning. */
    freshMs: number;
    /** From then on importance decays by e^(−(age − freshMs)/τ); τ in ms. */
    recencyTauMs: number;
    /**
     * Weight of popularity (0..1), against a base of 1 every story has: what
     * Mastodon users like is a hint, not a measure of importance.
     */
    popularityWeight: number;
    /** Weight of ln(newsrooms covering the story). */
    coverageWeight: number;
    /** Weight of ln(1 + posts that shared it). */
    sharerWeight: number;
  };
  /** Which story may lead the page. */
  lead: {
    /** Only stories of these sections (a rubric stands for every section it covers) … */
    eligibleSections: (RubricId | "region")[];
    /** … and never of these, however many report them. */
    barredSections: RubricId[];
    /** On the overview a lead may be this old (ms). */
    maxAgeMs: number;
    /** A section's big story may be this old (ms). */
    sectionMaxAgeMs: number;
    /** A section's big story must be reported by `clusterMinOutlets` newsrooms or be worth this much importance; else the section is a plain list. */
    sectionMinImportance: number;
    /** Forms of article that report no event (`storyFlagger.forms`) and are never a big story. */
    barredForms: StoryForm[];
    /** Those that are one only if fewer than `clusterMinOutlets` newsrooms have the story: a headline that is a quote may stand over an interview or over a speech. */
    loneBarredForms: StoryForm[];
    /** Importance added for the user's primary sources ("Leitquellen"), on the base of 1. */
    primarySourceBonus: number;
    /** The story most newsrooms report leads, from this many on; below, importance decides. */
    clusterMinOutlets: number;
    /** Reported by this many newsrooms, a story may lead whatever its section, or without one. */
    anySectionMinOutlets: number;
    /** Titles of recurring formats (live blogs, podcasts): never in the top block. RegExp sources, case-insensitive. */
    formatPatterns: string[];
  };
  /** "What happened next": new developments of stories the user has read. */
  continuity: {
    /** Stories in the block. */
    max: number;
  };
  /** "On your topics": what followed hashtags brought. Stories in the block, and of one hashtag. */
  topics: {
    max: number;
    perTagMax: number;
  };
  /** The sections: home, world and region, and the subjects there are enough stories on (`domain/models`). */
  section: {
    /** Sections on the page at most, home and world among them; the region comes on top. Of the subjects the largest stay. */
    max: number;
    /** Stories, those on the overview not counted, from which on a subject has a section … */
    subjectMinStories: number;
    /** … or keeps the one it had in the edition before. */
    subjectKeepStories: number;
    /** The personal score of a story that is news of the country only because one outlet has it among its local news is multiplied by this: it is not to crowd out the others. */
    localFactor: number;
    /** The first row of a section: only these make a story "new" and count for an outlet's share of the page. */
    rowSize: number;
    /** Stories a section shows at first, that row among them; the others wait behind a line at its end. */
    shownSize: number;
    /** With fewer stories there is no section, whichever it is; they go to the last block. */
    minStories: number;
    /** Stories of one outlet among the first `rowSize`, and again among the others shown at first (exceeded only where the list would stay short). */
    perOutletMax: number;
    /** Below the top block stories rank by score · e^(−age/τ); τ in ms. */
    recencyTauMs: number;
  };
  /** The block of videos that play in the app. */
  videos: {
    /** As `section.rowSize`. */
    size: number;
    /** Videos in the block at most; the others are ordinary stories of their sections. */
    shownSize: number;
    /** With fewer playable videos there is no block; they stay ordinary stories. */
    minStories: number;
    perOutletMax: number;
    /** Placed after this many sections. */
    afterSection: number;
  };
  /** The last block, "More news": a section like the others, for the stories without one or from one too small to show. */
  more: {
    /** As `section.rowSize` … */
    size: number;
    /** … and `section.shownSize`. */
    shownSize: number;
    /** … and `section.perOutletMax`: at most this many of one outlet in the first row, and as many below. A list that gets short by that stays short: the others are a press away. */
    perOutletMax: number;
  };
  /** app/EditionStore.ts — past editions, readable after the pool dropped their stories. */
  history: {
    /** Past editions kept (besides the current one), with every story they had. */
    max: number;
    titleMaxChars: number;
    /** A longer picture address is left out; a story with a longer address isn't kept. */
    urlMaxChars: number;
    teaserMaxChars: number;
  };
}

/** startpage/* — the jobs of a browser start page besides the news. */
export interface StartPageConfig {
  /** The new tab's start block, Firefox only: startpage/typedAddress.ts, frequentSites.ts, app/NewTabStart.ts, ui/StartBlock.ts. */
  newTab: {
    /** Tiles in the row, as many as Firefox shows in one. */
    maxSites: number;
    /** How many sites the browser is asked for: more than there are tiles, as some are left out, and to tell the paid ones by the user's own (at most 100). */
    askSites: number;
    /** Smallest icon a tile shows (pixels across); below it the letter, as in Firefox's own new tab. */
    minIconPx: number;
    /** Until Firefox has set up its own new tab, after it starts, its list is empty: asked for again this often … */
    sitesRetries: number;
    /** … this long after the last answer (ms). */
    sitesRetryMs: number;
    /** Longest text the field takes. */
    maxQueryChars: number;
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
    /** Asked for: one more than `view.days`, so that yesterday's report still fills the view. */
    forecastDays: number;
    /** Hours are kept for this many days: enough for now and the coming parts of the day. */
    hourlyDays: number;
    /** Several hours count as wet from this share of wet ones on (0..1)… */
    wetShare: number;
    /** …and where rain or snow is likely: from this chance on (0..1). The sentence says so then, too. */
    likelyFrom: number;
    /** "Feels like" is mentioned from this difference on (degrees). */
    feelsLikeFrom: number;
    /** startpage/weather/forecastView.ts — what a click on the glance shows. */
    view: {
      /** Days listed, today included. */
      days: number;
      /** Hours at which morning, afternoon, evening and night begin, ascending. */
      partStarts: number[];
      /** A part of the day with fewer hours left than this is over. */
      minPartHours: number;
      /** A chance of rain is shown in steps of this (0..1)… */
      chanceStep: number;
      /** …and from this one on. */
      chanceFrom: number;
      /** A forecast older than this says so. */
      oldAfterMs: number;
    };
    /** startpage/weather/outlook.ts — when the one sentence says what. */
    outlook: {
      /** Gusts worth a sentence, km/h (65: a storm gust to the German weather service). */
      gustsFrom: number;
      /** …rounded to this. */
      gustsStep: number;
      /** Rain or snow is over below this chance (0..1). */
      endsBelow: number;
      /** °C; at most this is frost. */
      frostUpTo: number;
      /** "Colder" and "warmer": this many degrees between two days' highs… */
      turnDegrees: number;
      /** …within this many days. */
      turnDays: number;
    };
    /** Matches asked for (100 at most): the service has an order of its own, and the town in the user's country may be far down. */
    askPlaces: number;
    /** …and offered, that town first. */
    maxPlaces: number;
    minQueryChars: number;
    maxNameChars: number;
  };
  /** ui/plainStatus.ts — messages in plain words, not a technician's. */
  plainStatus: {
    /** A server or network hiccup is mentioned only once nothing new has come for this long (ms). */
    quietMs: number;
    /** …and called unusual, with what one can do, only after this long (ms). */
    unusualAfterMs: number;
    /** Hours at which morning, midday, afternoon and evening begin in what people say, ascending. */
    dayPartHours: number[];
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
     * platform/ext/BrowserPages.ts (Firefox on a computer only) — where Firefox keeps its
     * settings for the home page and new tabs. An extension may not open that page, so
     * the user is given the address.
     */
    homeSettingsAddress: string;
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
    /** Asked for instead when a server refuses `scopes`: the news work, following doesn't. */
    readOnlyScopes: string;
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
    /**
     * Android: the sign-in page's tab also goes when the server has just sent the user back.
     * If the answer isn't here this long after (ms), the user has closed it.
     */
    closedTabGraceMs: number;
  };
  /** reader/ + ui/ReadingView.ts — articles in the app itself (Android). */
  reader: ReaderConfig;
  /** mastodon/MastodonApi.ts */
  mastodon: {
    /** `limit` for timeline page fetches. */
    timelinePageLimit: number;
    /** Websites taken from an account's profile (`sources/SourceBook`). */
    maxProfileSites: number;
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
       * the oldest status the pool has covered) — bounds each click's cost.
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
      /**
       * How servers title the preview of a single Fediverse post: "Name (@user@host)".
       * A card with such a title is a post, whatever its page says it is.
       */
      postTitlePattern: string;
    };
    /** pipeline/VideoResolver.ts — what the page's own player may load. */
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
       * Sites whose pages name their topics only in the visible text: the RegExp
       * source of the element(s) around those links.
       */
      tagLists: { host: string; pattern: string }[];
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
      /** The same in the words of a post without a link (`statusLinks.isPlea`): it asks for money, members or subscribers for whoever wrote it. General words only, no names. RegExp sources, case-insensitive. */
      pleaPatterns: string[];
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
     * pipeline/stages/SectionClassifier.ts — the words that name a rubric. Which section of the
     * page a story of it belongs to, the story's topics say as well (`domain/taxonomy`). Labels are compared folded: lower case, umlauts written out,
     * everything but letters and digits a hyphen ("Köln" = "koeln", "Science &
     * Environment" = "science-environment").
     */
    sectionClassifier: {
      /** Labels (page sections, breadcrumbs, URL directories) of each rubric. */
      aliases: Record<RubricId, string[]>;
      /** Labels that cover domestic and foreign politics alike; settled by the hints below. */
      politicsLabels: string[];
      /**
       * Labels of crime, courts, accidents, disasters, weather: news, of the country it happened in
       * — by the places the story names, else the outlet's own.
       */
      newsLabels: string[];
      /** Labels for whatever fits nowhere else ("Panorama"): what the story is about decides. */
      mixedLabels: string[];
      /** Labels of an outlet's own area ("Lokales"): no section, but at home for the outlet; with a region set, `region/regionMatcher` asks for them, too. */
      localLabels: string[];
      /** Words in tags and headline for a country's own institutions: those of the outlet's country. */
      institutions: string[];
      /** Tags and headline words that name a rubric when the page and the outlet don't. */
      tagHints: Partial<Record<RubricId, string[]>>;
      /** With more tags than this a single one of these words decides nothing. */
      loneHintMaxTags: number;
      /** When a story's topics decide on its section (`SectionClassifier.leading`): one of many tags mustn't. */
      topicVotes: {
        /** A topic the headline names weighs as much as this many that are only tags. */
        inHeadline: number;
        /** The root most of the weight lies under needs this share of it … */
        minShare: number;
        /** … or this many topics … */
        agreeing: number;
        /** … with at least this share … */
        agreeingShare: number;
        /** … and this many times the weight of any other root. */
        agreeingLead: number;
        /** Topics of these kinds say nothing about the subject by themselves: a company, a product. */
        loneKinds: string[];
      };
      /** One of at least this many letters also counts as the beginning of a longer word, where a headline mustn't name a subject. */
      subjectStemChars: number;
      /** Two-letter domains that say nothing about a country, as everybody uses them. Any other is its ISO 3166 code … */
      genericTlds: string[];
      /** … but for these. */
      tldCountries: Record<string, string>;
      /** Labels outlets also put on stories about something else … */
      contestedSections: RubricId[];
      /** … which this many keywords of one other section, and none of its own, show. */
      contestingKeywords: number;
    };
    /** pipeline/stages/StoryFlagger.ts — opinion, satire, paywalled, live, and the form of an article. RegExp sources are matched case-insensitively. */
    storyFlagger: {
      /** JSON-LD @types of opinion pieces. */
      opinionLdTypes: string[];
      /** Section labels / URL directories (folded, as in `sectionClassifier`) of opinion pieces. */
      opinionLabels: string[];
      opinionTitlePatterns: string[];
      /** JSON-LD @types that say a page is satire. */
      satireLdTypes: string[];
      /** Section labels of a page's own satire column. */
      satireLabels: string[];
      liveLdTypes: string[];
      liveLabels: string[];
      /** Headlines of live blogs, tickers and recurring formats. */
      liveTitlePatterns: string[];
      /**
       * What tells an article that reports no event of its own: labels and directories as above, and
       * patterns for headline, teaser and address. Not here: JSON-LD's ReportageNewsArticle — large
       * outlets put it on everything they publish.
       */
      forms: Record<Exclude<StoryForm, "plea">, { labels: string[]; titlePatterns: string[]; teaserPatterns: string[]; urlPatterns: string[] }>;
      /**
       * stages/ownAdvert.ts — a page on which an outlet asks its readers for support, or tells of its own members or
       * missing money: a `plea` like `statusLinks.pleaPatterns`. In the headline only, or in headline and teaser. General
       * words only, no names: `{outlet}` stands for the name of the outlet whose page it is, `{address}` for its host.
       * These are case-sensitive: "Ihre Spende" is yours, "ihre Spende" theirs.
       */
      ownAdvert: {
        titlePatterns: string[];
        patterns: string[];
        /** So many words in quotation marks are a name; more are what somebody else said, and don't count. */
        quotedNameMaxWords: number;
      };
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
     * What to do with outlets' names, and with the user's own lists of them (app/OutletListStore.ts).
     * No outlet is named here: what one is called and writes about comes from itself, whether it is
     * satire from Wikidata (`public/topics/satire.txt`), the catalogue, or the user.
     */
    outlets: {
      /** Words that name no outlet by themselves, and are left out behind its name (pipeline/outletName.ts; written as keys, `foldKey`). */
      genericNames: string[];
      /** An address this short may be made of the first letters of a name: "Kölner Stadt-Anzeiger", ksta.de. */
      abbreviationMaxChars: number;
      /** The shipped data about satire outlets, relative to the page (sources/satireData.ts). */
      satireUrl: string;
      /** Entries one of the user's lists can hold. */
      maxListEntries: number;
    };
    /** pipeline/StoryClusterer.ts */
    storyClusterer: StoryClustererKnobs;
    /**
     * pipeline/followUps.ts — new stories that continue one the user has read:
     * the same matcher, asked over days instead of hours and without its veto on
     * a turn of events, which is what a follow-up reports.
     */
    followUps: {
      /** How far back stories read count, and how far apart the two may be published. */
      windowMs: number;
      /** Published at least this long after the story read; closer is the same news, not the next step. */
      minGapMs: number;
      /** `storyClusterer.threshold` for this question. */
      threshold: number;
    };
    /** pipeline/languageDetector.ts + pipeline/storyLanguage.ts (typed in languageConfig.ts). */
    language: LanguageConfig;
    /** sources/* — who is a newsroom, and what is no news at all (typed in sourcesConfig.ts). */
    sources: SourcesConfig;
  };
  /** pipeline/stages/Ranker.ts */
  ranking: RankingKnobs;
  /** topics/* — how tags become topics (typed in topicsConfig.ts). */
  topics: TopicsConfig;
  /** app/SettingsStore.ts (PROFILE) */
  feed: FeedKnobs;
  /** app/SettingsStore.ts + app/RefreshScheduler.ts */
  progressive: ProgressiveConfig;
  /** discovery/* */
  discovery: DiscoveryConfig;
  /** hashtags/* — opt-in following of hashtags (typed in hashtagConfig.ts; docs/HASHTAG-FOLLOW.md). */
  hashtagFollow: HashtagFollowConfig;
  ui: {
    /** ui/StoryCard.ts, ui/editionPage.ts, app/SavedStore.ts */
    story: {
      /** A card's provider name longer than this isn't an outlet's name (pipeline/outletName.ts). */
      outletNameMaxChars: number;
      /** `interestSignal` from which "Why am I seeing this?" names the user's interests. */
      likedThreshold: number;
      /** Outlets named in "Also in …"; more become "and others". */
      alsoMaxNames: number;
      /** Stories "Saved" holds. */
      savedMax: number;
      /** Smallest distance (px) of a story's menu from the edge of the window. */
      menuMarginPx: number;
      /** How long the answer to an action stays, with its Undo (ms). */
      toastMs: number;
      /** A topic with a longer name isn't named in the answer to "More / less like this". */
      topicMaxChars: number;
      /** A picture narrower than this (px) counts as none: a logo, a tracking pixel. */
      minPictureWidthPx: number;
      /** An open menu closes when the page is scrolled by more than this (px). */
      menuCloseOnScrollPx: number;
      /** Max length of a teaser made from the post or its card (pipeline/Pipeline.ts). */
      descriptionMaxChars: number;
      /** Max length of a title made from the post text — a native video carries no link card. */
      titleMaxChars: number;
    };
    /** app/AppearanceStore.ts — until the user chooses. */
    appearance: {
      /** "normal", "large" or "xlarge" (styles/tokens.css). */
      textSize: string;
      /** "auto", "light" or "dark". */
      theme: string;
    };
    /** ui/SettingsDialog.ts */
    settings: {
      /** Main sources that can be chosen. */
      maxPrimarySources: number;
      /** Choices of "How far back" (hours) and "Check for news" (minutes; 0 = only when asked). */
      spanHours: number[];
      refreshMinutes: number[];
      /** Languages of stories always offered, after the page's own and those in the news (primary subtags). */
      languages: string[];
      /** Stories listed as hidden because of their language. */
      hiddenStoriesMax: number;
    };
    /** ui/FrontPage.ts */
    frontPage: {
      /** Where the user is on the page is stored this long after the last scroll (ms). */
      placeSaveMs: number;
      /** A press on the line at a section's end opens this many of the stories behind it. */
      restStep: number;
      /** What is open of them is drawn in slices of this many, so that a slow computer goes on reacting. */
      restSlice: number;
      /** Those above what is on the screen wait until the user hasn't scrolled for this long (ms): the page moves along with them. */
      restPauseMs: number;
      /** What a new edition would bring is worked out this long after the pool changed (ms). */
      previewDelayMs: number;
      /** This long after the page was drawn a message may still take its place above the stories (ms); later it must not move them. */
      settleMs: number;
      /** A new tab opens where the user was, if that was no longer ago than this (ms). */
      restoreMs: number;
      /** A longer story than this isn't part of "Watch all" (seconds). */
      queueMaxSeconds: number;
      /** "Nothing new" stays this long (ms). */
      noneNewMs: number;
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
       * The same for every player where the page is an app of its own (Android,
       * `EmbedSupport.isApp`): no pop-ups, which would replace the app, and no full
       * screen, which it can't give — the player's window has all of it already.
       */
      appIframeAllow: string;
      appIframeSandbox: string;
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
    /** ui/phone.ts */
    phone: PhoneConfig;
    /** ui/overlays.ts */
    overlays: {
      /** A reload waits at most this long for the step back from a closed dialog's history entry (ms). */
      stepBackMs: number;
    };
    /** ui/SetupView.ts — the checklist for whoever sets the page up. */
    setup: {
      /** Following fewer accounts than this, finding more is the thing to do. */
      fewSources: number;
    };
    /** ui/InterestsDialog.ts, topics/interestRows.ts */
    interests: {
      /** Neutral affinity on the −1..1 scale; learning and manual picks centre here. */
      neutral: number;
      /** Discrete affinity levels the dialog offers (a values), low → high. */
      levels: number[];
      /** Learned topics listed when the dialog opens: the strongest. */
      learnedMax: number;
      /** Other topics listed on request; the search finds every one. */
      othersMax: number;
    };
    /** ui/editionLogic.ts + app/EditionStore.ts — the front page, composed as editions. */
    edition: EditionConfig;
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
     * Stories whose source post is older than this are dropped from the pool. With
     * `feed.MIN_TIME_WINDOW_MS` (what is fetched back to) it bounds the pool:
     * 24 hours after a cold load, growing to 36 as refreshes add to it.
     */
    maxItemAgeMs: number;
    /**
     * Stories fetched by "Load older" are exempt from `maxItemAgeMs` for this long
     * after they were loaded (they're old by definition), then age out as usual.
     */
    backfillKeepMs: number;
    /** app/DismissedStore.ts: how long a dismissed story is remembered (and kept away). */
    dismissedKeepMs: number;
    /** Upper bound on remembered dismissals (oldest dropped first). */
    dismissedMax: number;
    /** app/ReadHistoryStore.ts: how long a story the user opened is remembered. */
    readKeepMs: number;
    /** Upper bound on remembered stories read (oldest dropped first). */
    readMax: number;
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
  /** explain/*, ui/RankingPanel.ts, ui/RankingDialog.ts — "Explain the ranking" (off by default). None of it changes the ranking. */
  explain: {
    /** Editions whose explanation is kept, the current one included (app/EditionStore.ts). */
    maxRecords: number;
    /** Articles of the pool noted per edition; the ones on the page always are. */
    maxArticles: number;
    /** Posts and topics noted per article: the most noticed, the weightiest. */
    maxPosts: number;
    maxTopics: number;
    /** Posts of which is remembered who boosted them into the timeline (explain/BoostLog.ts). */
    maxArrivals: number;
    titleMaxChars: number;
    /** Rivals shown on either side of a story. */
    neighbours: number;
    /** Rows of the table shown at a time. */
    tableRows: number;
    /** Popularity against the outlet's own usual (0..1) between these two counts as "about as usual". */
    usualFrom: number;
    usualTo: number;
    /** "What if it were older?": by this much (ms). */
    olderMs: number;
    /**
     * explain/readout.ts — the numbers on a story's picture, the most telling first: as many
     * as fit are shown. `lead`: on a view's large picture. A term of the ranking's lists is
     * added by naming it; its words are `ranking.readout` in the locale files.
     */
    readout: { small: ReadoutSpec[]; lead: ReadoutSpec[] };
  };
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
    /**
     * platform/native/pageUserAgent.ts — Android: what stands for the device in the `User-Agent`
     * sent to the websites whose pages are read. Chrome's own fixed text, the same on every phone.
     */
    appUserAgentPlatform: string;
  };
  /** topics/CooccurrenceStore.ts */
  cooccurrence: {
    /** Max distinct tags kept in `df`; beyond it the rarest (then oldest) are pruned. */
    maxTags: number;
    /** Max tag pairs kept in `co`; beyond it the rarest (then oldest) are pruned. */
    maxPairs: number;
    /** Prune down to this fraction of a cap (hysteresis: not on every flush). */
    pruneToFraction: number;
    /** Spellings remembered per topic (the most frequent ones). */
    maxSpellings: number;
    /** Buffered counts are written at most this long after the last observation. */
    flushDebounceMs: number;
  };
  /** startpage/* */
  startPage: StartPageConfig;
  /** app/HomeDesk.ts — the user's country, where neither region nor weather say it. */
  home: {
    /** Outlets with a country's address it takes to tell … */
    minOutlets: number;
    /** … and the share of them one country needs. */
    minShare: number;
  };
  /** region/* — the user's own region (typed in regionConfig.ts). */
  region: RegionConfig;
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
       * lock: past it the run is abandoned (it can no longer write the pool,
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
       * Fraction of that budget the edition's stories may claim first; the reserve gets
       * the rest (unused slots flow either way), so it always rotates forward.
       */
      visibleShare: number;
      /**
       * Staleness counts from a post age of at least this (ms), so a post read
       * seconds after it appeared doesn't claim every tick.
       */
      minPostAgeMs: number;
      /** Without a page to say what is on it (the background), the first this many by rank count as visible. */
      topItems: number;
    };
    /**
     * app/RefreshCycle.ts `fillPool` — completing the pool's time span
     * (`feed.MIN_TIME_WINDOW_MS`) after the most recent stories are up: on a
     * cold load, and when a refresh couldn't cover everything posted since the
     * last one.
     */
    poolBackfill: {
      /** Timeline pages per step; each step's stories are saved and shown before the next. */
      pagesPerStep: number;
      /**
       * Timeline pages one run may fetch; what is missing then follows with the next
       * refresh. A Mastodon server keeps 800 posts of a home timeline, 20 pages: with
       * as many, one run reaches the end of any.
       */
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
     * background's alarm-driven refresh, so a new tab finds a fresh pool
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
       * complete the pool's time span (`poolBackfill`) — only when some of it is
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
    homeSettingsAddress: "about:preferences#home",
    readerView: {
      checkTimeoutMs: 10_000,
      checkMaxBytes: 1024 * 1024,
      minTextChars: 600,
      minParagraphChars: 40,
    },
  },
  auth: {
    scopes: "read write:follows write:lists",
    readOnlyScopes: "read",
    appName: "Fedi News Dashboard",
    appWebsite: "https://github.com/blauertee/fedi-news-dashboard",
    androidRedirectUri: "de.jakobheinrich.fedinews://oauth",
    registrationReuseMs: 60 * 60 * 1000, // 1 hour
    closedTabGraceMs: 1500,
  },
  reader: DEFAULT_READER,
  mastodon: {
    timelinePageLimit: 40,
    maxProfileSites: 8,
  },
  pipeline: {
    timelineSource: {
      recentWindowMs: 3 * 60 * 60 * 1000, // 3 hours
      maxPages: 10,
      olderPagesPerClick: 2,
    },
    contentFilter: {
      videoHosts: ["youtube.com", "youtu.be", "vimeo.com", "dailymotion.com", "dai.ly"],
      postTitlePattern: "\\(@[^\\s()@]+@[^\\s()@]+\\)$",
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
      tagLists: [
        { host: "bbc.co.uk", pattern: "data-testid=\"topic-list\"[\\s\\S]*?</ul>|data-testid=\"followable-topic-tag\"[\\s\\S]*?</a>" },
        { host: "bbc.com", pattern: "data-testid=\"topic-list\"[\\s\\S]*?</ul>|data-testid=\"followable-topic-tag\"[\\s\\S]*?</a>" },
        { host: "netzpolitik.org", pattern: "class=\"taxonomy-(?:category|post_tag)\\b[\\s\\S]*?</div>" },
      ],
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
      ignoredPathPattern: "/(?:spenden?|spendenaktion|donate|donations?|unterstuetzen|abo|abos|abonnement|abonnieren|subscribe|subscriptions?|newsletter|shop|gewinnspiele?|verlosung(?:en)?|adventskalender|boutique|suscribirse|impressum)(?:\\.\\w+)?(?:/|$)|(?:geschenk|jahres|probe|[/-])abo(?:[-./]|$)|gift-subscription",
      pleaPatterns: [
        "(?:^|[^\\p{L}\\p{N}\\s„“”\"»«‚‘']\\s*|\\bbitte\\s+)(?:spende|spendet|spenden sie)\\s+(?:jetzt|heute|noch heute|auch du|hier)(?![\\p{L}\\p{N}])",
        "(?:^|[^\\p{L}\\p{N}\\s„“”\"»«‚‘']\\s*)(?:werdet?|werden sie)\\s+(?:jetzt\\s+|noch heute\\s+)?(?:teil von|(?:förder)?mitglied(?![\\p{L}\\p{N}])|abonnent|unterstützer|förder)",
        "(?:^|[^\\p{L}\\p{N}\\s„“”\"»«‚‘']\\s*|\\bbitte\\s+)unterstütz(?:e|t|en sie)\\s+(?:uns(?![\\p{L}\\p{N}])|(?:auch )?unsere(?:n|r)? (?:arbeit|journalismus|recherche|redaktion))",
        "\\bunterstützt (?:du|ihr) (?:uns|unsere(?:n|r)? (?:arbeit|journalismus|recherche|redaktion))(?![\\p{L}\\p{N}])",
        "\\bdank (?:eurer|deiner) (?:unterstützung|spenden?) (?:bleibt|bleiben|ist|sind|können wir)(?![\\p{L}\\p{N}])",
        "\\b(?:verschenke?n?|verschenkst du|bestellen?|bestell|schließ|hol dir)(?![\\p{L}\\p{N}])[^.!?]{0,40}(?<![\\p{L}\\p{N}])abo(?![\\p{L}\\p{N}])",
        "(?<![\\p{L}\\p{N}])abo(?![\\p{L}\\p{N}])[^.!?]{0,30}(?<![\\p{L}\\p{N}])(?:verschenk|abschließ|bestell)",
        "\\bnoch keine?(?![\\p{L}\\p{N}])[^.!?]{0,20}(?<![\\p{L}\\p{N}])abo(?![\\p{L}\\p{N}])",
        "(?:^|[^\\p{L}\\p{N}\\s„“”\"»«‚‘']\\s*|\\bplease\\s+)(?:donate|subscribe)\\s+(?:today|now|here)\\b",
        "(?:^|[^\\p{L}\\p{N}\\s„“”\"»«‚‘']\\s*|\\bplease\\s+)support (?:us\\b|our (?:work|journalism|reporting|newsroom)\\b)",
        "(?:^|[^\\p{L}\\p{N}\\s„“”\"»«‚‘']\\s*)become a (?:\\w+ )?(?:member|subscriber|supporter)\\b",
        "\\bmember drive\\b",
      ],
      articlePathPattern: "\\d{4,}|[^/-]+-[^/-]+-[^/-]+",
      titleMinChars: 20,
      titleMaxChars: 140,
      titleMinWords: 3,
      leadingMarksPattern: "^\\s*(?:\\([A-ZÄÖÜ]{2,4}\\+\\)|\\+\\+|€)\\s*",
    },
    // The full word lists are in public/config.json; these keep the in-code fallback usable.
    sectionClassifier: {
      aliases: {
        national: ["inland", "innenpolitik"],
        world: ["ausland", "international", "welt", "world"],
        economy: ["wirtschaft", "finanzen", "business"],
        science: ["wissen", "wissenschaft", "gesundheit", "digital", "science", "technology"],
        culture: ["kultur", "culture"],
        sport: ["sport", "fussball", "sports"],
      },
      politicsLabels: ["politik", "politics"],
      newsLabels: ["kriminalitaet", "justiz", "blaulicht", "wetter"],
      mixedLabels: ["panorama", "gesellschaft"],
      localLabels: ["region", "regional", "lokales", "local"],
      institutions: ["bundestag", "bundesregierung", "bundeskanzler"],
      tagHints: {
        economy: ["wirtschaft"],
        science: ["wissenschaft"],
        culture: ["kultur"],
        sport: ["sport", "bundesliga"],
      },
      genericTlds: ["com", "eu", "io", "me", "tv"],
      tldCountries: { uk: "GB" },
      contestedSections: ["economy"],
      contestingKeywords: 2,
      loneHintMaxTags: 12,
      topicVotes: { inHeadline: 3, minShare: 0.34, agreeing: 2, agreeingShare: 0.125, agreeingLead: 1.2, loneKinds: ["org", "product"] },
      subjectStemChars: 6,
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
      satireLdTypes: ["SatiricalArticle"],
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
        "^heute(?:[ -](?:journal|xpress))?\\s+(?:vom\\s+\\d|\\d{1,2}:\\d{2} uhr)",
        "\\bdie lage (?:am (?:morgen|mittag|abend|wochenende)|zum (?:morgen|abend))\\b",
        "\\b(?:news kompakt|nachrichten kompakt|kurz informiert|news des tages|das wichtigste (?:am (?:morgen|mittag|abend)|vom tage?|des tages)|der tag im überblick)\\b",
      ],
      forms: {
        interview: {
          labels: ["interview", "interviews", "im-gespraech", "nachgefragt"],
          titlePatterns: ["^interview\\b", "\\binterview\\s*(?::|\\||$)", "\\bim (?:interview|gespräch)\\s*(?::|\\||$)", "^(?!(?:streit|kritik|debatte|empörung|reaktion|warnung|sorge|entsetzen|trauer|ärger)\\w*\\s)[^:„“\"»«]{4,60}\\s(?:über|zu|zur|zum)\\s[^:]{3,60}:\\s*[„“\"»‘'].+[“”\"«’']\\s*$", "^[„“\"»‘'][^“”\"«’']+[”“\"«’']:\\s.+\\son\\s"],
          teaserPatterns: ["(?:^|[.!?]\\s+)(?:im interview\\b|ein (?:interview|gespräch) (?:über|mit)\\b|im gespräch (?:erklärt|erzählt|spricht|mit)\\b)", "(?:^|[.!?]\\s+)in an interview\\b"],
          urlPatterns: ["[/.-]interview-mit-"],
        },
        feature: {
          labels: ["reportage", "reportagen", "reportage-und-recherche", "portraet", "portraets", "portrait", "portraits", "feature", "features", "longread", "longreads"],
          titlePatterns: ["(?:^|:\\s)wenn\\s", "\\bunterwegs mit\\b", "\\bein besuch (?:in|im|bei)\\b", "^portr(?:ä|ai)t\\b"],
          teaserPatterns: ["\\bunsere? reporter\\w*\\b", "\\bunterwegs mit\\b"],
          urlPatterns: [],
        },
        appeal: {
          labels: ["petition", "petitionen", "spenden", "spendenaufruf", "in-eigener-sache"],
          titlePatterns: ["\\boffener brief\\b", "\\bopen letter\\b", "\\bspenden(?:ziel|aufruf)\\b", "^uns fehlen\\b", "\\bsupport us\\b", "\\b(?:unterstütz|hilf)\\w* uns\\b"],
          teaserPatterns: ["\\boffene[nr] brief\\b", "\\bspendenziel\\b"],
          urlPatterns: ["/offener-brief-"],
        },
        digest: {
          labels: ["marktberichte", "marktbericht", "presseschau", "pressestimmen", "newsletter", "podcast", "podcasts"],
          titlePatterns: ["^(?:marktbericht|presseschau|pressestimmen|wochenrückblick|jahresrückblick|monatsrückblick|dossier)\\b", "\\bbriefing:", "^der (?:große )?überblick\\b", "^(?:week|year) in review\\b"],
          teaserPatterns: ["^dossier\\b"],
          urlPatterns: [],
        },
        statement: {
          labels: [],
          titlePatterns: ["^(?:[^„“”\"»«]{2,70}(?::|\\||\\s[-–])\\s+)?[„“”\"»][^„“”\"»«]{15,}[“”\"«]$"],
          teaserPatterns: [],
          urlPatterns: [],
        },
      },
      ownAdvert: {
        titlePatterns: [
          "{outlet} (?:braucht|benötigt|needs)(?: (?:jetzt|dringend|gerade|now))* (?:[Dd]eine|[Ee]ure|Ihre|your)n? (?:\\p{L}+ )?(?:Support|Unterstützung|Spenden?|Hilfe|support|help|donations?)(?!\\p{L})",
          "{outlet}[-‑](?:Club|Community|Förderkreis|Förderverein|Freundeskreis|Genossenschaft)(?!\\p{L}).*(?:[Mm]itglied|Unterstützer|Abonnent)",
          "(?:[Mm]itglied|Unterstützer|Abonnent).*{outlet}[-‑](?:Club|Community|Förderkreis|Förderverein|Freundeskreis|Genossenschaft)(?!\\p{L})",
          "{outlet}[-‑](?:Geschenk|Jahres|Probe)?-?[Aa]bo(?!\\p{L})",
          "(?<!\\p{L})[Uu]ns fehlen (?:(?:noch|rund|knapp|etwa|aktuell) )*\\d{1,3}\\.\\d{3} (?:Euro|€)(?!\\p{L})",
          "(?<!\\p{L})uns (?:(?:noch|rund|knapp|etwa|aktuell) )*\\d{1,3}\\.\\d{3} (?:Euro|€) fehlen(?!\\p{L})",
        ],
        patterns: [
          "(?<!\\p{L})(?:[Ww]ir (?:brauchen|benötigen)|(?:brauchen|benötigen) wir)(?: (?:jetzt|dringend|dafür|dazu|weiter|weiterhin|auch))* (?:[Dd]eine|[Ee]ure|Ihre)n? (?:\\p{L}+ )?(?:Support|Unterstützung|Spenden?)(?!\\p{L})",
          "(?<!\\p{L})geht nur (?:mit|dank) (?:[Dd]einer|[Ee]urer|Ihrer|[Dd]einen|[Ee]uren|Ihren) (?:\\p{L}+ )?(?:Unterstützung|Spenden?)(?!\\p{L})",
          "(?:^|[.!?] ){address} (?:spenden|unterstützen)(?= ?[–—?!:-]|$)",
          "(?<!\\p{L})[Ww]e need your (?:support|donations?)(?!\\p{L})",
          "(?<!\\p{L})only possible (?:with|thanks to) your (?:support|donations?)(?!\\p{L})",
          "(?<!\\p{L})(?:gift|discount)(?!\\p{L})[^.!?]{0,30}(?<!\\p{L})subscriptions? to {outlet}(?!\\p{L})",
        ],
        quotedNameMaxWords: 2,
      },
      paywallClaimIgnoredHosts: ["spiegel.de"],
      paywallPageMarkers: [{ host: "spiegel.de", pattern: "\"paywall\":\\{\"attributes\":\\{[^}]*\"is_active\":true",}],
      paywallUrlPatterns: [
        "^https://www\\.welt\\.de/(?:[^?#]*/)?plus[0-9a-f]{9,}/",
        "^https://www\\.heise\\.de/(?:[^?#]*/)?heiseplus/",
        "^https://[^/]+/plus/[^?#]+",
      ],
      paywallPostPatterns: ["\\([A-ZÄÖÜ]{2,4}\\+\\)", "(?:^|(?<!\\d[\\d.,]*(?:\\s*(?:mio|mrd|tsd|tausend|million(?:en)?|milliarden?)\\.?)?)\\s)€\\s*(?:$|https?:)"],
    },
    outlets: {
      genericNames: ["news", "nachrichten", "startseite", "homepage", "home"],
      abbreviationMaxChars: 5,
      satireUrl: "./topics/satire.txt",
      maxListEntries: 500,
    },
    storyClusterer: {
      threshold: 0.2,
      sameOutletThreshold: 0.75,
      certainThreshold: 0.7,
      windowMs: 24 * 60 * 60 * 1000,
      sameOutletWindowMs: 20 * 60 * 60 * 1000,
      copyMinTitleWords: 4,
      minSharedTitle: 2,
      oneFactSimilarity: 0.4,
      oneFactRare: 5,
      minSharedRare: 1,
      nameWords: 3,
      rareMaxItems: 30,
      minPoolSize: 400,
      enoughFacts: 18,
      rareFactWeight: 4,
      apartDiscount: 0.5,
      linkSimilarity: 0.2,
      sameWordingShare: 0.6,
      maxSize: 24,
      sliceMs: 12,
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
          placePattern: "(?<![\\p{L}\\p{N}-])(?:[Ii]n|[Ii]m|[Bb]ei|[Aa]us|[Nn]ahe|[Nn]ach|[Aa]uf)\\s+(?:de[rmn]\\s+)?(\\p{Lu}[\\p{L}\\p{N}]+(?:[- ]\\p{Lu}\\p{L}+)*)",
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
          placePattern: "(?<![\\p{L}\\p{N}-])(?:[Ii]n|[Aa]t|[Oo]n|[Nn]ear|[Ff]rom)\\s+(?:the\\s+)?(\\p{Lu}[\\p{L}\\p{N}]+(?:[- ]\\p{Lu}\\p{L}+)*)",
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
        "\\bdax (?:schließt|startet|eröffnet|beendet|legt|gibt|verliert|gewinnt|fällt|steigt|kaum|im|mit|vor|nach)\\b|\\bwall street (?:opens|closes|ends)\\b",
      ],
      turnPatterns: [
        "überstimm|\\bkipp|gekippt|aufgehoben|\\bhebt .* auf\\b|widerruf|overrid|overrul|overturn|\\brevers|\\blift(?:s|ed)\\b",
        "abgesagt|zurückgezogen|\\bzieht .* zurück\\b|stopp(?:t|en)\\b|scheiter|abgelehnt|\\blehnt .* ab\\b|\\bcancel|scrapp|withdr[ae]w|\\bcalls? off\\b|\\breject",
        "\\bverlänger|\\bextend",
        "\\bwomöglich vor\\b|\\bvor (?:der |dem )?(?:entscheidung|urteil|abstimmung)\\b|\\bentscheide[nt] heute\\b|\\bmögliches urteil\\b|\\b(?:ahead of|before) (?:the )?(?:vote|decision|ruling|verdict)\\b",
        "\\bbeendet\\b|\\bbefreit\\b|\\büberwältigt|\\bgefasst\\b|\\btot aufgefunden\\b|\\bfindet leiche|\\bfreed\\b|\\bfound (?:dead|safe)\\b|\\bcaptured\\b",
      ],
      kickerPattern: "^.{2,50}?(?::|\\s[-–|])\\s",
      boilerplatePatterns: [
        "hier finden sie informationen zu dem thema[^.]*\\.",
        "\\blesen sie (?:jetzt|mehr|hier)\\b",
        "\\bmehr \\.\\.\\.|\\bmehr\\.\\.\\.",
      ],
    },
    followUps: {
      windowMs: 7 * 24 * 60 * 60 * 1000,
      minGapMs: 6 * 60 * 60 * 1000,
      threshold: 0.25,
    },
    language: DEFAULT_LANGUAGE,
    sources: DEFAULT_SOURCES,
  },
  ranking: {
    K_BOOST: 2,
    BASELINE_WINDOW: 50,
    BASELINE_MIN: 8,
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
  topics: DEFAULT_TOPICS,
  hashtagFollow: DEFAULT_HASHTAGS,
  feed: {
    MIN_TIME_WINDOW_MS: 24 * 60 * 60 * 1000, // 24 hours
  },
  progressive: {
    REFRESH_INTERVAL_MS: 10 * 60 * 1000, // 10 minutes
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
    story: {
      outletNameMaxChars: 40,
      likedThreshold: 0.05,
      alsoMaxNames: 3,
      savedMax: 300,
      menuMarginPx: 8,
      toastMs: 10_000,
      topicMaxChars: 24,
      minPictureWidthPx: 200,
      menuCloseOnScrollPx: 40,
      descriptionMaxChars: 280,
      titleMaxChars: 120,
    },
    appearance: {
      textSize: "normal",
      theme: "auto",
    },
    settings: {
      maxPrimarySources: 3,
      spanHours: [12, 24, 36],
      refreshMinutes: [15, 30, 60, 0],
      languages: ["de", "en", "fr", "es", "it", "nl", "pl", "pt", "tr"],
      hiddenStoriesMax: 200,
    },
    frontPage: {
      placeSaveMs: 300,
      restStep: 30,
      restSlice: 12,
      restPauseMs: 150,
      previewDelayMs: 400,
      settleMs: 500,
      restoreMs: 30 * 60 * 1000,
      queueMaxSeconds: 15 * 60,
      noneNewMs: 60_000,
    },
    videoPlayer: {
      loadTimeoutMs: 20_000,
      iframeAllow: "autoplay; encrypted-media; picture-in-picture; fullscreen",
      iframeSandbox: "allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox",
      anyHostIframeAllow: "autoplay; picture-in-picture; fullscreen",
      anyHostIframeSandbox: "allow-scripts allow-same-origin",
      appIframeAllow: "autoplay; encrypted-media",
      appIframeSandbox: "allow-scripts allow-same-origin",
      referrerPolicy: "strict-origin",
      defaultAspect: 16 / 9,
      minAspect: 0.5,
      maxAspect: 2.4,
      queueGapMs: 5000,
    },
    phone: DEFAULT_PHONE,
    overlays: { stepBackMs: 1000 },
    setup: { fewSources: 5 },
    interests: {
      neutral: 0,
      levels: [-1, -0.5, 0, 0.5, 1],
      learnedMax: 10,
      othersMax: 100,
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
      composeRetryMs: 2_000,
      composeRetries: 5,
      carryOverMax: 3,
      carryOverRankFactor: 2,
      outletShareMax: 0.25,
      outletMinStories: 4,
      oldAfterMs: 7 * 24 * 60 * 60 * 1000,
      restMin: 3,
      lastSeenWriteMs: 60 * 1000,
      briefing: {
        size: 7,
        minSize: 4,
        perOutletMax: 2,
        perSectionMax: 3,
        minDistinctSections: 3,
        outletPenalty: 0.1,
        sectionPenalty: 0.05,
        freshMs: 6 * 60 * 60 * 1000,
        recencyTauMs: 16 * 60 * 60 * 1000,
        popularityWeight: 0.3,
        coverageWeight: 0.5,
        sharerWeight: 0.1,
      },
      lead: {
        eligibleSections: ["national", "world", "economy", "region"],
        barredSections: ["sport"],
        maxAgeMs: 8 * 60 * 60 * 1000,
        sectionMaxAgeMs: 24 * 60 * 60 * 1000,
        sectionMinImportance: 0.75,
        barredForms: ["interview", "feature", "appeal", "digest", "plea"],
        loneBarredForms: ["statement"],
        primarySourceBonus: 0.3,
        clusterMinOutlets: 2,
        anySectionMinOutlets: 2,
        formatPatterns: [
          "\\bin 100 sekunden\\b",
          "\\blive-?(blog|ticker)\\b",
          "\\bnews-?(blog|ticker)\\b",
          "^\\s*\\+\\+\\+",
          "^die lage am (?:morgen|mittag|abend)\\b",
          "^(?:tagesschau|tagesthemen|heute[ -]journal)(?:\\s*(?:\\d|vom\\b|um\\b|am\\b|[:|]|$)|\\s+[-–])",
          "podcast",
          "\\bnewsletter\\b",
          "\\bquiz\\b",
        ],
      },
      continuity: {
        max: 2,
      },
      topics: {
        max: 4,
        perTagMax: 2,
      },
      section: {
        max: 8,
        subjectMinStories: 4,
        subjectKeepStories: 3,
        localFactor: 0.7,
        rowSize: 3,
        shownSize: 9,
        minStories: 3,
        perOutletMax: 2,
        recencyTauMs: 24 * 60 * 60 * 1000,
      },
      videos: {
        size: 3,
        shownSize: 12,
        minStories: 2,
        perOutletMax: 2,
        afterSection: 2,
      },
      more: {
        size: 9,
        shownSize: 21,
        perOutletMax: 2,
      },
      history: {
        max: 6,
        titleMaxChars: 200,
        urlMaxChars: 1024,
        teaserMaxChars: 300,
      },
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
      "tinyurl.com", "is.gd", "lnkd.in", "t.co", "flip.it", "ift.tt", "share.google",
    ],
    truncateMinBreakFraction: 0.6,
  },
  cache: {
    maxItemAgeMs: 36 * 60 * 60 * 1000, // 36 hours
    backfillKeepMs: 24 * 60 * 60 * 1000, // 24 hours
    dismissedKeepMs: 14 * 24 * 60 * 60 * 1000, // 14 days
    dismissedMax: 1000,
    readKeepMs: 30 * 24 * 60 * 60 * 1000, // 30 days
    readMax: 500,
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
    EXPLICIT_FACTOR: 5,
  },
  explain: {
    maxRecords: 3,
    maxArticles: 600,
    maxPosts: 5,
    maxTopics: 12,
    maxArrivals: 3000,
    titleMaxChars: 140,
    neighbours: 3,
    tableRows: 50,
    usualFrom: 0.35,
    usualTo: 0.65,
    olderMs: 3 * 60 * 60 * 1000, // 3 hours
    readout: {
      small: [
        { term: "measure" },
        { term: "rank" },
        { term: "points.favourites" },
        { term: "points.boosts", show: "boosts" },
        { term: "popularity" },
        { term: "score.interest", zero: "dash" },
        { term: "score.dislike" },
        { term: "measure.age", show: "age" },
        { term: "importance.coverage", show: "count", zero: "skip" },
        { term: "importance.primary" },
        { term: "checks.newsroom" },
        { term: "checks.unwarned" },
        { term: "checks.event" },
        { term: "measure.age", as: "freshness" },
      ],
      lead: [
        { term: "measure" },
        { term: "rank" },
        { term: "points.favourites" },
        { term: "points.boosts", show: "boosts" },
        { term: "popularity" },
        { term: "score.interest", zero: "dash" },
        { term: "score.dislike" },
        { term: "measure.age", show: "age" },
        { term: "measure.age", as: "freshness" },
        { term: "importance.coverage", show: "count", zero: "skip" },
        { term: "importance.primary" },
        { term: "checks.newsroom" },
        { term: "checks.unwarned" },
        { term: "checks.event" },
        { term: "lead.lead" },
        { term: "lead.leadCovered" },
        { term: "lead.leadFresh" },
        { term: "lead.sectionLead" },
        { term: "lead.leadNone" },
        { term: "remarks.fewPosts" },
      ],
    },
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
    appUserAgentPlatform: "Linux; Android 10; K",
  },
  cooccurrence: {
    maxTags: 4000,
    maxPairs: 20_000,
    pruneToFraction: 0.8,
    maxSpellings: 8,
    flushDebounceMs: 2000,
  },
  home: { minOutlets: 3, minShare: 0.6 },
  region: DEFAULT_REGION,
  startPage: {
    newTab: {
      maxSites: 8,
      askSites: 50,
      minIconPx: 16,
      sitesRetries: 10,
      sitesRetryMs: 300,
      maxQueryChars: 2000,
    },
    weather: {
      forecastUrl: "https://api.open-meteo.com/v1/forecast",
      geocodingUrl: "https://geocoding-api.open-meteo.com/v1/search",
      attributionUrl: "https://open-meteo.com/",
      timeoutMs: 15000,
      gridDegrees: 0.1,
      cacheTtlMs: 2 * 60 * 60 * 1000,
      negativeCacheTtlMs: 30 * 60 * 1000,
      forecastDays: 8,
      hourlyDays: 3,
      wetShare: 0.25,
      likelyFrom: 0.6,
      feelsLikeFrom: 3,
      view: {
        days: 7,
        partStarts: [6, 12, 18, 23],
        minPartHours: 2,
        chanceStep: 0.1,
        chanceFrom: 0.2,
        oldAfterMs: 6 * 60 * 60 * 1000,
      },
      outlook: {
        gustsFrom: 65,
        gustsStep: 5,
        endsBelow: 0.3,
        frostUpTo: 0,
        turnDegrees: 5,
        turnDays: 4,
      },
      askPlaces: 50,
      maxPlaces: 5,
      minQueryChars: 2,
      maxNameChars: 80,
    },
    plainStatus: {
      quietMs: 3 * 60 * 60 * 1000,
      unusualAfterMs: 24 * 60 * 60 * 1000,
      dayPartHours: [5, 11, 14, 18],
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
      topItems: 20,
    },
    poolBackfill: {
      pagesPerStep: 2,
      maxPagesPerRun: 20,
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
