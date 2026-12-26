import type { Zone } from "../hashtags/evidence.js";

/**
 * The `hashtagFollow` slice of the config: following hashtags for topics the user
 * really cares about, off until switched on. What the numbers mean and where they come
 * from: docs/HASHTAG-FOLLOW.md. Durations in ms.
 */

/** hashtags/evidence.ts, EvidenceLog.ts — how sure the app must be that a topic really interests the user (§1). */
export interface HashtagEvidenceKnobs {
  /** The exposure log: stories older than this, or beyond `maxEntries`, are forgotten. */
  keepMs: number;
  maxEntries: number;
  /** Topics logged per story. */
  maxTopicsPerStory: number;
  /** An observation counts half after this long. */
  halfLifeMs: number;
  /** A story counts as shown once this share of it was visible for `dwellMs`. */
  visibleShare: number;
  dwellMs: number;
  /** The log is written at most this often while reading. */
  flushMs: number;
  /** Stories shown / opened in all before anything is decided. */
  minShownTotal: number;
  minOpenedTotal: number;
  /** Per topic: stories shown and opened, days with an open, time between first and last, outlets opened. */
  minShown: number;
  minOpened: number;
  minDays: number;
  minSpanMs: number;
  minOutlets: number;
  /** Opens per topic and day that count in full; more share this weight. */
  dailyOpensCap: number;
  /** How many times one "Less like this" outweighs simply not opening. */
  dismissWeight: number;
  /** ln-scale spread of the sceptical prior around "no special interest". */
  priorSd: number;
  /** ln-scale spread of real interests, for the evidence ratio. */
  alternativeSd: number;
  /** The odds of opening must be at least `minLift` times the usual with this certainty. */
  credibleLevel: number;
  minLift: number;
  /** Expected false interests per memory span over *all* tested topics together. */
  falseFollowBudget: number;
  /** How often stories in each zone of the page are opened, relative to the average: a first guess, worth `zoneStrength` opens. */
  zonePrior: Record<Zone, number>;
  zoneStrength: number;
  /** The rows of a section from this one on (0 = the first below the larger story) are `lowRow`. */
  lowRowFrom: number;
  /** Weight (in opens) of "this outlet / this day is like any other". */
  outletStrength: number;
  dayStrength: number;
  /** Bounds of the baseline chance to open a story. */
  minOpenChance: number;
  maxOpenChance: number;
  /** A topic set by hand to at least this affinity counts as asked for: the highest level. */
  explicitAffinity: number;
}

/** hashtags/specificity.ts — what makes a topic too broad, from the user's own pool (§2). */
export interface HashtagSpecificityKnobs {
  minLength: number;
  maxLength: number;
  /**
   * The weight of stories observed before the pool can judge breadth, and of those with
   * the topic. The counts halve every `topics.statistics.halfLifeDays` (21), so in the
   * long run these are 10 stories a day, and one on the topic every twelve days.
   */
  minPool: number;
  minDf: number;
  /** A topic on more than this share of all stories is broad. */
  maxShare: number;
  /** A word this many outlets use as a URL section is a rubric. */
  rubricOutlets: number;
  /** The rubric memory's bounds: section names, and outlets remembered per name. */
  maxRubrics: number;
  maxOutletsPerRubric: number;
  /** A word that this many names of other topics are built on is an umbrella term… */
  umbrellaCompounds: number;
  /** …counting those with this many letters more (longer ones are run-together headlines). */
  umbrellaMinExtra: number;
  umbrellaMaxExtra: number;
  umbrellaMinLength: number;
  /** One outlet's share of a topic's stories above which it is that outlet's own. */
  maxOutletShare: number;
  /** The last guard, not the mechanism: generic words the tests above could miss in a small pool. */
  stoplist: string[];
}

/** hashtags/supply.ts — what the server must say about a tag before it is followed (§2). */
export interface HashtagSupplyKnobs {
  /** Posts per day the tag may bring into the home timeline. */
  maxRawPerDay: number;
  /** Band for the expected stories per day that pass the gate. */
  minStoriesPerDay: number;
  maxStoriesPerDay: number;
  /** Prior for the share of posts that qualify, as `priorQualified` of `priorPosts`. */
  priorQualified: number;
  priorPosts: number;
  /** The busiest day's share of the week above which the tag is a one-day event. */
  maxBurst: number;
  /** Of the six complete days the server reports. */
  minActiveDays: number;
  minAccountsPerDay: number;
  /** One account's share of the qualifying posts, once there are this many. */
  maxAccountShare: number;
  minForSourceTest: number;
  minLanguageShare: number;
}

/** hashtags/TagGate.ts — which posts of strangers may bring a story in (§3). */
export interface HashtagGateKnobs {
  /** Never an outlet, whoever shares them: platforms, link collectors, press-release services. */
  excludedDomains: string[];
  /** Evaluations that must have seen a domain among the followed accounts' stories. */
  minDaysForOutlet: number;
  maxOutlets: number;
  maxHashtags: number;
  minAccountAgeMs: number;
  /** Unexpired tag stories in the pool, in all and per tag. */
  maxInPool: number;
  maxPerTagInPool: number;
  /** Ranking: a tag story counts as averagely popular and never scores above this. */
  neutralPopularity: number;
  maxScore: number;
  /** How long "follows / doesn't follow this account" is remembered, and for how many. */
  accountCacheMs: number;
  maxAccounts: number;
  /** Accounts asked about in one request. */
  relationshipsPerRequest: number;
  /** Days of per-tag delivery counts kept. */
  deliveryDays: number;
}

export interface HashtagFollowConfig {
  evidence: HashtagEvidenceKnobs;
  specificity: HashtagSpecificityKnobs;
  supply: HashtagSupplyKnobs;
  gate: HashtagGateKnobs;
  /** The control loop: how many tags, and when one has to go (§4). */
  control: {
    maxTags: number;
    /** Tag stories' share of all stories the user's sources bring in a day. */
    maxPageShare: number;
    /** A topic whose stories mostly (this share) carry a followed tag adds nothing. */
    maxOverlap: number;
    /** A new tag isn't judged before this. */
    probationMs: number;
    minShownToJudge: number;
    /** It is judged by the stories shown in this span — further back if they are fewer than `minShownToJudge`. */
    judgeMs: number;
    /** Stay while the chance of at least `keepLift` times the usual interest is `keepChance`. */
    keepLift: number;
    keepChance: number;
    weakEvaluations: number;
    /** Leave after this long without a story, or at this many posts a day over `minFloodDays`. */
    silentMs: number;
    floodRawPerDay: number;
    minFloodDays: number;
    /** A newcomer must be worth this many times the weakest tag. */
    replaceFactor: number;
    cooldownMs: number;
    /** After the user undid or removed one. */
    undoneCooldownMs: number;
    /** "Follow again" protects a tag from being judged for this long. */
    protectMs: number;
    /** Tags remembered as still followed on another account. */
    maxOrphans: number;
  };
  /** hashtags/HashtagController.ts — when it runs and what it may ask. */
  evaluation: {
    periodMs: number;
    /** Working through the topics pauses after this long (ms) to let the browser react. */
    sliceMs: number;
    retryMs: number;
    /** Ask a server without hashtag following again after this. */
    unsupportedRetryMs: number;
    minFollowGapMs: number;
    /** API requests per evaluation. */
    requestBudget: number;
    /** Candidates looked up per evaluation (two requests each), and how long an answer holds… */
    maxProbes: number;
    probeCacheMs: number;
    /** …unless this many times as many outlets are familiar by now: then the tag may bring more. */
    probeOutletGrowth: number;
    maxCachedProbes: number;
    sampleSize: number;
    followedPageLimit: number;
    /** Time for unfollowing everything when signing out and deleting the settings. */
    releaseTimeoutMs: number;
  };
  /** app/HashtagFeature.ts — the line on the page that announces a change. */
  notice: {
    /** It counts as seen, for good and in every tab, once it stood there this long. */
    seenMs: number;
    /** A change older than this is no news any more. */
    keepMs: number;
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;

export const DEFAULT_HASHTAGS: HashtagFollowConfig = {
  evidence: {
    keepMs: 180 * DAY_MS,
    maxEntries: 5000,
    maxTopicsPerStory: 20,
    halfLifeMs: 90 * DAY_MS,
    visibleShare: 0.5,
    dwellMs: 1000,
    flushMs: 10000,
    minShownTotal: 150,
    minOpenedTotal: 15,
    minShown: 8,
    minOpened: 5,
    minDays: 4,
    minSpanMs: 14 * DAY_MS,
    minOutlets: 2,
    dailyOpensCap: 2,
    dismissWeight: 3,
    priorSd: 1,
    alternativeSd: 1.5,
    credibleLevel: 0.95,
    minLift: 2,
    falseFollowBudget: 0.05,
    zonePrior: { lead: 2, top: 1.2, sectionLead: 1.4, row: 0.8, lowRow: 0.6, followUp: 1, topics: 0.8 },
    zoneStrength: 10,
    lowRowFrom: 4,
    outletStrength: 3,
    dayStrength: 2,
    minOpenChance: 0.005,
    maxOpenChance: 0.9,
    explicitAffinity: 1,
  },
  specificity: {
    minLength: 2,
    maxLength: 30,
    minPool: 300,
    minDf: 3,
    maxShare: 0.04,
    rubricOutlets: 2,
    maxRubrics: 600,
    maxOutletsPerRubric: 4,
    umbrellaCompounds: 5,
    umbrellaMinExtra: 3,
    umbrellaMaxExtra: 14,
    umbrellaMinLength: 4,
    maxOutletShare: 0.8,
    stoplist: [
      "news", "nachrichten", "breaking", "breakingnews", "eilmeldung", "aktuell", "politik",
      "politics", "deutschland", "germany", "deutsch", "germans", "video", "videos", "foto",
      "photo", "medien", "presse", "info", "heute", "meinung", "kommentar", "podcast", "interview",
      "live", "liveticker", "fediverse", "mastodon",
    ],
  },
  supply: {
    maxRawPerDay: 60,
    minStoriesPerDay: 0.25,
    maxStoriesPerDay: 4,
    priorQualified: 0.5,
    priorPosts: 5,
    maxBurst: 0.5,
    minActiveDays: 5,
    minAccountsPerDay: 2,
    maxAccountShare: 0.6,
    minForSourceTest: 4,
    minLanguageShare: 0.4,
  },
  gate: {
    excludedDomains: [
      "youtube.com", "youtu.be", "vimeo.com", "dailymotion.com", "bsky.app", "x.com", "twitter.com",
      "facebook.com", "instagram.com", "tiktok.com", "threads.net", "reddit.com", "medium.com",
      "substack.com", "msn.com", "share.google", "news.google.com", "archive.is", "archive.ph",
      "wikipedia.org", "github.com", "presseportal.de",
    ],
    minDaysForOutlet: 2,
    maxOutlets: 400,
    maxHashtags: 12,
    minAccountAgeMs: 30 * DAY_MS,
    maxInPool: 8,
    maxPerTagInPool: 3,
    neutralPopularity: 0.5,
    maxScore: 0.85,
    accountCacheMs: DAY_MS,
    maxAccounts: 2000,
    relationshipsPerRequest: 40,
    deliveryDays: 28,
  },
  control: {
    maxTags: 6,
    maxPageShare: 0.15,
    maxOverlap: 0.5,
    probationMs: 21 * DAY_MS,
    minShownToJudge: 12,
    judgeMs: 45 * DAY_MS,
    keepLift: 1.25,
    keepChance: 0.2,
    weakEvaluations: 3,
    silentMs: 28 * DAY_MS,
    floodRawPerDay: 90,
    minFloodDays: 3,
    replaceFactor: 1.5,
    cooldownMs: 60 * DAY_MS,
    undoneCooldownMs: 180 * DAY_MS,
    protectMs: 60 * DAY_MS,
    maxOrphans: 20,
  },
  evaluation: {
    periodMs: DAY_MS,
    sliceMs: 12,
    retryMs: 2 * 60 * 60 * 1000,
    unsupportedRetryMs: 30 * DAY_MS,
    minFollowGapMs: 3 * DAY_MS,
    requestBudget: 10,
    maxProbes: 3,
    probeCacheMs: 14 * DAY_MS,
    probeOutletGrowth: 1.5,
    maxCachedProbes: 100,
    sampleSize: 40,
    followedPageLimit: 200,
    releaseTimeoutMs: 8000,
  },
  notice: { seenMs: 4000, keepMs: 14 * DAY_MS },
};
