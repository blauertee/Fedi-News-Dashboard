/**
 * sources/* — who is a newsroom, and what becomes a story at all (docs/ARCHITECTURE.md,
 * "Whose stories"). No list of newsrooms is here, or anywhere: which outlets count is
 * learned from the user's own follows and from what pages declare. The hosts below are
 * *kinds of site that publish no news of their own*, whoever runs them.
 */

/** Kinds of site whose pages are never a news story, whatever they call themselves. */
export type NoNewsKind =
  | "encyclopedia"
  | "archive"
  | "shop"
  | "campaign"
  | "fiction"
  | "code"
  | "document"
  | "event"
  | "appeal"
  | "social";

export interface SourcesConfig {
  /** app/SharedPostsStore.ts: what to do with merely boosted stories until somebody chooses. */
  sharedPosts: "news" | "none" | "all";
  /** sources/sourceKind.ts: hosts (and their subdomains) of each such kind. */
  noNewsHosts: Record<NoNewsKind, string[]>;
  /** The same by address: a RegExp source matched against `host/path` (without `www.`), case-insensitively. */
  noNewsAddresses: Partial<Record<NoNewsKind, string>>;
  /** What a page tells about itself, where neither host nor address gave it away. */
  noNewsPages: {
    /** RegExp source for `<meta name="generator">` of encyclopedia software. */
    encyclopediaGenerators: string;
    /** `og:type` values that name something else than an article. */
    ogTypes: string[];
    /** JSON-LD @types that do, on a page without an article node. */
    ldTypes: string[];
  };
  /**
   * RegExp source finding the original's address inside that of an archived copy; the
   * first group is the original.
   */
  archivedOriginalPattern: string;
  /**
   * Sites that carry what others publish: video platforms, link collectors, press
   * portals. A link there may be a story, but the site is never a newsroom, and its
   * pages' declarations are the platform's template.
   */
  carrierHosts: string[];
  /** Hosts whose subdomains belong to different people: `name.substack.com` is a site of its own. */
  hostingHosts: string[];
  /** pipeline/stages/MetadataEnricher.ts → sources/pageClaim.ts: what a page declares itself to be. */
  claim: {
    /** JSON-LD @types only a news publisher would choose. */
    newsLdTypes: string[];
    /** `<meta>` names/properties that carry the date of publication. */
    dateMetaNames: string[];
  };
  /** sources/standing.ts — from evidence to standing. */
  standing: {
    /** An account speaks for a site if its profile names the site and this share of its links lead there… */
    voiceMinShare: number;
    /** …and it has posted this many of them (counts fade with `book.halfLifeMs`: a little less than meant). */
    voiceMinLinks: number;
    /** An account also vouches for a site its profile doesn't name if this share of its links lead there… */
    devotedMinShare: number;
    /** …this many (fading, too), in posts of this many days… */
    devotedMinLinks: number;
    devotedMinDays: number;
    /** …and this share of them to addresses that look like an article's: a shop's or a puzzle's don't. */
    devotedMinArticles: number;
    /** A site's name of at most this many letters must begin the account's or be a word of its own in it. */
    shortNameChars: number;
    /** This many followed accounts bringing stories of a site make it a probable newsroom… */
    minAccounts: number;
    /** …if there were at least this many different ones. The same is asked of a site with an account of its own, and of one whose pages declare news. */
    minStories: number;
    /** With pages that declare news: so many accounts on so many days make it a trusted one. */
    trustedAccounts: number;
    trustedDays: number;
    /** Share of a site's pages that must declare a dated article for either (pages that can't be read don't count). */
    minArticleShare: number;
    /** A site's stories without a section get the one this share of its others are in, once there were this many of those. */
    usualSectionShare: number;
    usualSectionMinStories: number;
  };
  /** sources/SourceBook.ts — what is remembered (CACHE). */
  book: {
    /** Evidence halves after this long. */
    halfLifeMs: number;
    /** Who brought a site, and on which days, counts this long. */
    keepMs: number;
    maxSites: number;
    maxAccounts: number;
    /** Accounts and days remembered per site, and days per link target. */
    maxPerEntry: number;
    /** Sites remembered per account, those it links to most. */
    sitesPerAccount: number;
    /** From so many links on (they fade) it is worth saying that none of an account's led to a story. */
    linkingMin: number;
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;

export const DEFAULT_SOURCES: SourcesConfig = {
  sharedPosts: "news",
  noNewsHosts: {
    encyclopedia: ["wikipedia.org", "wikimedia.org", "wikidata.org", "wiktionary.org", "wikibooks.org", "wikiquote.org", "fandom.com"],
    archive: ["archive.is", "archive.ph", "archive.today", "archive.li", "archive.fo", "archive.md", "archive.vn", "web.archive.org", "archive.org", "ghostarchive.org"],
    shop: ["amazon.com", "amazon.de", "amazon.co.uk", "amzn.to", "ebay.com", "ebay.de", "etsy.com"],
    campaign: [
      "change.org", "openpetition.de", "openpetition.eu", "avaaz.org", "weact.campact.de", "gofundme.com", "chuffed.org",
      "betterplace.org", "startnext.com", "kickstarter.com",
    ],
    fiction: ["archiveofourown.org", "fanfiction.net", "wattpad.com", "fanfiktion.de"],
    code: ["github.com", "gitlab.com", "codeberg.org", "sourceforge.net"],
    document: ["docs.google.com", "drive.google.com", "forms.gle", "dropbox.com", "openstreetmap.org", "maps.google.com", "maps.app.goo.gl"],
    event: ["eventbrite.com", "eventbrite.de", "meetup.com", "pretix.eu"],
    appeal: ["patreon.com", "ko-fi.com", "liberapay.com", "paypal.com", "steadyhq.com"],
    social: [
      "bsky.app", "x.com", "twitter.com", "facebook.com", "instagram.com", "tiktok.com", "threads.net", "threads.com",
      "reddit.com", "linkedin.com", "pinterest.com", "t.me",
    ],
  },
  noNewsAddresses: {
    encyclopedia: "^[^/]+/wiki/.",
    shop: "^(?:shop|store)\\.|^[^/]+/(?:products?|cart|warenkorb)/.",
    campaign: "^(?:actions?|petitions?|petitionen)\\.|^[^/]+/(?:.*/)?(?:petition(?:s|en)?|urgent-actions?)/",
    event: "^[^/]+/(?:termine?|veranstaltung(?:en)?|kalender|events?|calendar|tickets?)/.",
    appeal: "^(?:spenden?|donate)\\.|^[^/]+/(?:[a-z]{2}/)?(?:spenden?|donate|donations?|unterstuetzen|mitglied-werden)(?:/|$)|^[^/]+/(?:[a-z]{2}/)?(?:abos?|abonnieren|abonnement|subscribe|subscriptions?|gift-subscriptions?)/?$|/(?:newsletter|anmeldung|sign-?up|register)/?$",
  },
  noNewsPages: {
    encyclopediaGenerators: "^(?:mediawiki|dokuwiki)\\b",
    ogTypes: ["product", "product.item", "product.group", "book", "books.book", "profile", "game", "place", "music.song", "music.album", "video.movie", "video.tv_show"],
    ldTypes: ["Product", "ProductGroup", "Book", "Recipe", "ProfilePage", "FAQPage", "QAPage", "CollectionPage", "Event", "MusicEvent", "SoftwareApplication", "JobPosting", "Course", "Movie", "TVSeries"],
  },
  archivedOriginalPattern: "^https?://[^/]+/(?:web/)?(?:\\d{4,14}[a-z_]*/)?(https?://.+)$",
  carrierHosts: [
    "youtube.com", "youtu.be", "vimeo.com", "dailymotion.com", "dai.ly", "twitch.tv", "mixcloud.com", "soundcloud.com",
    "spotify.com", "spreaker.com", "flipboard.com", "msn.com", "news.google.com", "presseportal.de",
  ],
  hostingHosts: [
    "substack.com", "medium.com", "wordpress.com", "blogspot.com", "tumblr.com", "ghost.io", "github.io", "noblogs.org",
    "blogger.com", "wixsite.com", "beehiiv.com", "steady.page",
  ],
  claim: {
    newsLdTypes: [
      "NewsArticle", "ReportageNewsArticle", "AnalysisNewsArticle", "BackgroundNewsArticle", "OpinionNewsArticle",
      "ReviewNewsArticle", "AskPublicNewsArticle", "LiveBlogPosting",
    ],
    dateMetaNames: ["article:published_time", "og:article:published_time", "date", "pub_date", "pubdate", "publish-date", "publishedDate", "dc.date", "DC.date", "DC.date.issued", "parsely-pub-date", "sailthru.date"],
  },
  standing: {
    voiceMinShare: 0.5,
    voiceMinLinks: 0.9,
    devotedMinShare: 0.9,
    devotedMinLinks: 9,
    devotedMinDays: 2,
    devotedMinArticles: 0.6,
    shortNameChars: 3,
    minAccounts: 3,
    minStories: 1.5,
    trustedAccounts: 2,
    trustedDays: 2,
    minArticleShare: 0.5,
    usualSectionShare: 0.9,
    usualSectionMinStories: 7.5,
  },
  book: {
    halfLifeMs: 30 * DAY_MS,
    keepMs: 60 * DAY_MS,
    maxSites: 1500,
    maxAccounts: 1000,
    maxPerEntry: 12,
    sitesPerAccount: 4,
    linkingMin: 2.5,
  },
};
