import { SUBJECT_ROOTS, TOPIC_ROOTS, type SubjectRubric, type TopicId } from "./taxonomy.js";

/** The two things we keep; everything else is filtered out. */
export type ContentKind = "article" | "video";

/**
 * The sections with a place of their own, whatever the news are about. `national` is domestic news
 * and politics of the user's country, whichever that is (`app/HomeDesk`), `world` everything
 * abroad, `region` the user's own state (only once one is set).
 */
export type PlaceSection = "national" | "world" | "region";
export const PLACE_SECTIONS: readonly PlaceSection[] = ["national", "world", "region"];

/**
 * A section of the front page: one of those, or a subject — a root of the topic tree that readers
 * look for under its own name (`SUBJECT_ROOTS`). Which subjects an edition has follows from its
 * stories (`ui/editionLogic`, `ui.edition.section` in config); what they are called, from the topic dictionary.
 */
export type SectionId = PlaceSection | TopicId;

/** Every section there can be, in the order of the page. */
export const SECTION_IDS: readonly SectionId[] = [...PLACE_SECTIONS, ...SUBJECT_ROOTS];

/**
 * What a publisher's own words can say of where a story belongs (`pipeline/stages/SectionClassifier`).
 * `economy` is also money and consumer topics, `science` also health, climate and technology, `culture`
 * also media and travel.
 */
export type RubricId = "national" | "world" | SubjectRubric;
export const RUBRIC_IDS: readonly RubricId[] = ["national", "world", "economy", "science", "culture", "sport"];

/** The rubric a section's stories are filed under by those who publish them; undefined for the region, which is nobody's rubric. */
export function rubricOf(section: SectionId): RubricId | undefined {
  if (section === "national" || section === "world") return section;
  return TOPIC_ROOTS.find((r) => r.id === section)?.rubric;
}

/**
 * An article that isn't the report of an event: a conversation; a reportage, a portrait, a
 * "When the …" piece; an open letter or a call for donations; a recurring round-up or a dossier; a post in which
 * an outlet asks for support for itself or tells of its own members, in a post or on a page (`plea`); what somebody said and nothing else, by its headline (`statement`).
 */
export type StoryForm = "interview" | "feature" | "appeal" | "digest" | "plea" | "statement";

/**
 * What kind of story an item is, beyond article/video. Only ever set to `true`
 * (or to the form it has); an absent flag means "no sign of it", not "certainly not" — the detection is
 * conservative (`pipeline/stages/StoryFlagger`).
 */
export interface StoryFlags {
  /** Comment, column, editorial. */
  opinion?: true;
  /** From a satire outlet, or from a page's own satire section. */
  satire?: true;
  /** The full text needs a subscription. */
  paywalled?: true;
  /** A live blog, a news ticker or a recurring format ("tagesschau in 100 Sekunden"). */
  live?: true;
  /** What it is instead of a news report. */
  form?: StoryForm;
}

/** Mastodon preview card (the subset the pipeline relies on). */
export interface PreviewCard {
  type: "link" | "photo" | "video" | "rich";
  url: string;
  title: string;
  description: string;
  image: string | null;
  providerName: string;
  /**
   * The provider's oEmbed HTML (an `<iframe>` for `video` cards). Untrusted:
   * never inserted anywhere — `VideoResolver` reads only the iframe's `src`
   * and checks it against the embed allowlist.
   */
  html: string;
  /** oEmbed `embed_url` (rarely set; some providers fill it instead of `html`). */
  embedUrl: string;
  /** oEmbed width/height of the embed (0 when unknown) — the video's aspect. */
  width: number;
  height: number;
  /** What the linked page declares its language to be, as the user's server read it. */
  language?: string | null;
  /** The date of publication and the author, where the page declares them (Mastodon 4.3+). */
  publishedAt?: string | null;
  authorName?: string;
}

/** Minimal slice of a Mastodon status used by the pipeline. */
export interface MastodonStatus {
  id: string;
  uri: string;
  url: string | null;
  /** ISO 8601 timestamp; used to measure how much time the feed covers. */
  createdAt: string;
  favouritesCount: number;
  reblogsCount: number;
  card: PreviewCard | null;
  /** The post body as HTML (used as a description fallback when the linked
   *  page exposes no structured/OG description). */
  content: string;
  /** Hashtag names on the post (without the leading `#`). */
  hashtags: string[];
  /** Set when the status is an Announce (boost); the resolved original. */
  reblog: MastodonStatus | null;
  /** On such an original, once resolved: the followed account that boosted it. Absent on its author's own post. */
  boostedBy?: Account;
  mediaAttachments: MediaAttachment[];
  account: Account;
  /** BCP-47 language the author set, if any — often wrong; for a boost it is the original post's. */
  language?: string | null;
  isReply?: boolean;
  sensitive?: boolean;
  /** The content warning ("" = none). */
  spoilerText?: string;
  /** Set by `hashtags/TagGate`: only a hashtag the app follows brought this
   *  post in (its name as the server writes it); the author isn't followed. */
  viaTag?: string;
}

export interface MediaAttachment {
  type: "image" | "video" | "gifv" | "audio" | "unknown";
  /** The file on the user's instance (Mastodon transcodes videos to mp4). */
  url: string;
  /** A still frame (videos) / thumbnail, on the user's instance. */
  previewUrl: string | null;
  /** The original on the remote server, for media of federated posts. */
  remoteUrl: string | null;
  /** From `meta.original` (0 when unknown). */
  width: number;
  height: number;
  /** Seconds, from `meta.original.duration` (0 when unknown). */
  durationSec: number;
}

/**
 * A video the page can play in its own player (`ui/VideoPlayerDialog`).
 * Produced by `pipeline/VideoResolver` from the post's card, its attachments
 * and the page's metadata; every URL in it has passed the resolver's checks
 * (https, allowlisted embed host or a progressive video file).
 */
export interface VideoInfo {
  /** `iframe`: an allowlisted provider player. `file`: a plain mp4/webm for `<video>`. */
  kind: "iframe" | "file";
  /** The sanitized player or file URL — the only thing ever loaded from the video host. */
  src: string;
  /** A still to show before play (already known: card image / attachment preview). */
  poster: string | null;
  /** Intrinsic size when known (0 = unknown) — gives the player its aspect ratio. */
  width: number;
  height: number;
  /** Length in seconds (0 = unknown). */
  durationSec: number;
  /** Display name of the host ("YouTube", "PeerTube", "tagesschau", or the outlet). */
  provider: string;
  /** The embed rule that accepted `src` (`pipeline.videoResolver.embedRules[].id`), or "file". */
  rule: string;
  /** A Mastodon `gifv`: muted, looping, no sound to offer. */
  loop?: boolean;
  /**
   * Where else the video plays, in the order to try, should `src` fail: servers
   * delete old copies of others' files, and outlets take their mp4s down.
   */
  fallbacks?: VideoSource[];
}

/** One place a video plays from. */
export type VideoSource = Pick<VideoInfo, "kind" | "src" | "rule" | "provider">;

export interface Account {
  id: string;
  /** `user@instance` (`MastodonApi` qualifies the user's own server's accounts too). */
  acct: string;
  displayName: string;
  url: string;
  followersCount: number;
  /** ISO 8601 (Mastodon rounds it to the day). */
  createdAt?: string;
  /** The user's server has silenced the account. */
  limited?: boolean;
  /** The websites its profile links to (hosts without `www.`). */
  sites?: string[];
}

/** Summary stats derived from an engagement ring buffer (see `OutletBaseline`). */
export interface OutletBaselineStats {
  /** Number of buffered samples. */
  count: number;
  mean: number;
  /** Sample variance of the buffered log-engagement values. */
  variance: number;
}

export interface Outlet {
  domain: string;
  displayName: string;
  baseline: OutletBaselineStats;
}

/** Engagement aggregated across every sharer of the same canonical URL. */
export interface Engagement {
  favourites: number;
  reblogs: number;
}

/**
 * The last observed interaction counts of one sharer status, and when they were
 * observed (epoch ms). Kept per status so a refresh can update *some* sharers
 * (a bounded per-tick request budget, timeline deltas) and still sum correctly.
 */
export interface SharerStats extends Engagement {
  at: number;
  /**
   * The account that posted it, `user@instance` in lower case — for a boost the
   * original author, not the booster. With `outletDomain` this is the item's
   * outlet identity (`pipeline/outletIdentity`).
   */
  acct: string;
  /** Posted by an account the user follows — not merely boosted by one, nor brought by a hashtag. */
  followed?: true;
}

/** What a page declares itself to be: a newsroom's story, a dated article, or no story at all (`sources/pageClaim`). */
export type PageClaim = "news" | "article" | "page";

/** The places of the user's region a story names. */
export interface NearMark {
  /** For which region and which state of its place names this was worked out. */
  stamp: string;
  /** Its page files it as local, wherever that is. */
  local?: true;
  /** Its address names a place outside the region. */
  elsewhere?: true;
  /** The place, as it is written there, and where it stands. */
  place?: string;
  by?: "title" | "address" | "tags";
  /** It means the place beyond reasonable doubt. */
  sure?: true;
  /** A town `known` everywhere by this name, or the only place that has it; absent: one of several. */
  name?: "known" | "unique";
  /** Headline or teaser name a place there, whatever else does. */
  told?: true;
}

/**
 * A story of the news pool. Card fields come first, enrichment (topics, tags,
 * section) and the score follow in the pipeline. What the page shows of it is
 * copied into the edition (`ui/editionPage`).
 */
export interface NewsItem {
  canonicalUrl: string;
  /** URL of the Fediverse post that surfaced this item (for attribution). */
  postUrl: string | null;
  /** Every source status (sharer) of this article, keyed by status id, with its
   *  last observed counts. `engagement` is their sum; the StatsUpdater re-fetches
   *  the stalest entries to keep it live. */
  sharers: Record<string, SharerStats>;
  /** ISO 8601 timestamp of the source post; how long the pool keeps it goes by this. */
  sourcePostCreatedAt: string;
  /** When its page, else the preview card, says it came out (ISO 8601); absent if neither does. Its age: `util/age.cameOutAt`. */
  publishedAt?: string;
  kind: ContentKind;
  title: string;
  description: string;
  imageUrl: string | null;
  outletDomain: string;
  /** What the outlet calls itself (`pipeline/outletName`); absent when unknown. */
  outletName?: string;
  /** Raw tags as harvested from metadata, before normalization. */
  tags: string[];
  /** Normalized topic ids for this item; the leaves it sits under in the tree. */
  topics: TopicId[];
  engagement: Engagement;
  /** Normalized popularity in (0,1): sigmoid of the log-engagement z-score vs
   *  the outlet's own baseline. */
  popularity: number;
  /** Final ranking score `(p + BETA · boost01) · gate`. */
  score: number;
  /** Combined interest display value ∈ [−1,1]: positive = loved (boost/β),
   *  negative = being suppressed (−(1−gate)); ~0 = neutral. Emitted by the
   *  ranker. */
  interestSignal: number;
  /** The topic id driving a negative `interestSignal` (the effective-affinity
   *  argmin). Null when not gated. */
  gatingTopic: TopicId | null;
  read: boolean;
  /**
   * What the page declares itself to be, or what the preview card says the user's
   * server read there. Absent when neither could be read: then only the source's
   * standing vouches for the story (`sources/standing`).
   */
  claim?: PageClaim;
  /** Whoever shared it marked its picture as sensitive or put a warning before it: it is shown without. */
  sensitive?: true;
  /**
   * A video this item can play in the page's own player. Video stories carry one
   * whenever the source is playable; an article whose page embeds a video may
   * carry one too (it stays an article, with a "play video" button). Absent
   * when there is nothing playable — the story then opens the site.
   */
  video?: VideoInfo;
  /**
   * Set (epoch ms) on items fetched by "Load older": they extend the pool
   * downward and are exempt from the age TTL
   * for `cache.backfillKeepMs` after loading. Absent on regular items.
   */
  backfilledAt?: number;
  /**
   * The front-page section the story belongs to (`pipeline/stages/SectionClassifier`).
   * Absent when nothing says so clearly — no section is better than a wrong one.
   */
  section?: SectionId;
  /**
   * What the story itself says of that, whoever reads it: its section, and the country it is
   * about if that is what the section rests on (ISO 3166, several joined by `+`) — or, if nobody can tell the
   * country, the `language` its outlet writes in: at home where people speak it. `by`: it has no rubric; only
   * the words of its tags and headline name the section, or what it is about does (`topics`), or, where no topic is known of it, words that leave
   * no doubt that it is news of a country (`words`), or no more than that its outlet has it among its local news (`local`): news of
   * the outlet's own country then, and only for who is at home there.
   * `section` follows from it and from where the user is at home (`app/HomeDesk`).
   */
  filed?: { section?: SectionId; country?: string; language?: string; by?: "tags" | "topics" | "words" | "local" };
  /** What it says of the user's region, once one is set (`region/regionMatcher`). */
  near?: NearMark;
  /** Why it is under `region`: the place it names and where, or that its outlet is from there. `filedOnly`: its outlet
   *  files it there, but neither headline nor teaser names a place of the region — that says little of the event. */
  regional?: { by: "title" | "address" | "tags" | "outlet"; place?: string; filedOnly?: true };
  /** What kind of story it is; absent when no flag applies. */
  flags?: StoryFlags;
  /**
   * The language headline and teaser are in (`pipeline/storyLanguage`), a lower-case
   * primary subtag. Absent when it couldn't be determined.
   */
  lang?: string;
  /**
   * The story is here only because the app follows this hashtag for the user
   * (`KünstlicheIntelligenz`, without `#`): nobody they follow shared it. It stands
   * only in "On your topics", is limited in number and says so ("via #…") — the rules are
   * in docs/HASHTAG-FOLLOW.md §3. Gone as soon as a followed account shares it.
   */
  viaTag?: string;
}
