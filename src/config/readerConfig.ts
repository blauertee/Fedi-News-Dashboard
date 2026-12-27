/** reader/ — an article's page, made readable in the app — and ui/ReadingView.ts, which shows it. */
export interface ReaderConfig {
  /** reader/ArticleReader.ts */
  article: {
    /** The page must be here within this long (ms). */
    fetchTimeoutMs: number;
    /** A page longer than this isn't shown in the app: cut off, its article might lack its end (bytes). */
    maxBytes: number;
    /** Articles kept in memory for as long as the page is open, to be there at once the second time. Never stored. */
    keep: number;
    /** Where Mozilla's Readability lies beside the page; loaded with the first article. */
    libraryUrl: string;
    /** An answer with one of these types is a page (matched at the start of `Content-Type`; none at all passes, too). */
    pageTypes: string[];
    /** JSON-LD types of pages that are there to be watched or listened to: without much text, that is what is said about them. */
    mediaTypes: string[];
    /** A picture this close to the start of the text is the article's lead picture (characters before it). */
    leadPictureWithinChars: number;
  };
  /** reader/extract.ts */
  extract: {
    /** Fewer characters of running text: nothing to read. */
    minTextChars: number;
    /** Paragraphs shorter than this don't count as running text. */
    minParagraphChars: number;
    /** The author's name is looked for in this many blocks at the start of the text… */
    bylineWithinBlocks: number;
    /** …and a line with it that is no longer than this says who wrote the article, and nothing else. */
    bylineMaxChars: number;
    /** A page with more elements isn't worked through: it would hold up the phone. */
    maxElements: number;
  };
  /** reader/sanitize.ts — what of a page's markup is let through. */
  sanitize: {
    /** Elements nested deeper than this are taken as plain text. */
    maxDepth: number;
    /** Of several sizes of a picture, the smallest at least this wide (px). */
    pictureWidthPx: number;
    /** A picture that says it is smaller than this either way is a counter or an ornament (px). */
    minPicturePx: number;
    /** Pictures written into the page itself (`data:`): shorter ones are placeholders, longer ones too much (characters). */
    minDataImageChars: number;
    maxDataImageChars: number;
    /** A link around several blocks of text is a box advertising something, and left out, if it holds no more than this (characters). */
    maxTeaserChars: number;
  };
  /** ui/ReadingView.ts */
  view: {
    /** The text sizes "Aa" goes through (rem). */
    textSizes: number[];
    /** Which of them it starts with (its place in the list). */
    defaultSize: number;
  };
}

export const DEFAULT_READER: ReaderConfig = {
  article: {
    fetchTimeoutMs: 12_000,
    maxBytes: 4 * 1024 * 1024,
    keep: 8,
    libraryUrl: "./vendor/readability/Readability.js",
    pageTypes: ["text/html", "application/xhtml+xml"],
    mediaTypes: ["VideoObject", "AudioObject", "PodcastEpisode", "RadioEpisode", "TVEpisode", "Movie", "Clip", "BroadcastEvent"],
    leadPictureWithinChars: 300,
  },
  extract: { minTextChars: 500, minParagraphChars: 40, bylineWithinBlocks: 3, bylineMaxChars: 140, maxElements: 30_000 },
  sanitize: { maxDepth: 60, pictureWidthPx: 1200, minPicturePx: 80, minDataImageChars: 600, maxDataImageChars: 400_000, maxTeaserChars: 800 },
  view: { textSizes: [1.125, 1.3125, 1.5625], defaultSize: 0 },
};

/** ui/phone.ts — a phone held sideways: wide, and very short. */
export interface PhoneConfig {
  /** A window at most this high, wider than high and used by touch is a phone held sideways (px). `styles/phone.css` does the rest. */
  shortMaxHeightPx: number;
  /** There, the bar goes after this much scrolling down (px)… */
  barHideAfterPx: number;
  /** …and comes back after this much up. */
  barShowAfterPx: number;
}

export const DEFAULT_PHONE: PhoneConfig = { shortMaxHeightPx: 500, barHideAfterPx: 32, barShowAfterPx: 12 };
