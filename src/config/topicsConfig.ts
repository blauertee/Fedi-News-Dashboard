/**
 * The `topics` slice of the config: how tags become topics (docs/TOPICS.md).
 * Typed and defaulted here, like the knobs in `settings.ts`, because the slice
 * is long; `Config.ts` puts it in its place and `public/config.json` carries
 * the values in force.
 */

export interface TopicsConfig {
  /** Min document frequency before a tag enters the vocabulary (noise floor). */
  MIN_TAG_DF: number;
  /** topics/tagText.ts */
  text: {
    /** Shorter keys are no topics ("k"). */
    minChars: number;
    /** Longer tags are headlines or lists, not topics. */
    maxChars: number;
    maxWords: number;
    /** What publishers put in front of a subject ("Schwerpunkt …", "topic:…"). RegExp, case-insensitive. */
    framingPattern: string;
    /** A year at the end belongs to the occasion, not the topic ("Bundestagswahl 2025"). RegExp. */
    trailingYearPattern: string;
    /** Content-management codes ("pagetype:story", "package-dmcy…=="). RegExp, case-insensitive. */
    codePattern: string;
    /** Words for a rubric, a format or a day, in any spelling: they name no subject. */
    notTopics: string[];
    /** An outlet's name counts inside a longer tag ("Heise Serien") from this many letters on. */
    minOutletName: number;
    /** What stands before a country's ending without being the outlet's name (`bbc.co.uk`). */
    secondLevelDomains: string[];
    /** Endings a plural or case adds, per language; tried only against words that are known or seen. */
    endings: Record<string, string[]>;
    /** What must be left of a word after cutting an ending. */
    minStem: number;
  };
  /** topics/EntityIndex.ts */
  dictionary: {
    /** The shipped dictionary, relative to the page. */
    url: string;
    /** It is taken apart in slices of this (ms). */
    sliceMs: number;
  };
  /** topics/placeNames.ts: names of places, and what belongs to a country. */
  places: {
    /** Root topics whose people and institutions tell which country's politics a story is about. */
    politicalRoots: string[];
    /** Words of the longest name looked for. */
    maxNameWords: number;
    /** A genitive s is only cut from a name that keeps this many letters. */
    minStem: number;
  };
  /** topics/TopicSpotter.ts: topics read out of a story's own words, when its tags name none. */
  inText: {
    enabled: boolean;
    /** At most this many topics per story, those of the headline first. */
    maxTopics: number;
    /** Words a name can have ("Senat der Vereinigten Staaten"). */
    maxNameWords: number;
    /** Shorter words must be written in capitals ("KI"), unless the topic is really called that ("Rom"). */
    minWordChars: number;
    /** An organisation's abbreviation of at least this many letters may be written like a word ("Nato"). */
    minAcronymChars: number;
    /** Articles a name may begin with ("The Verge"). */
    articles: string[];
    /** Endings a name or noun takes on in a sentence, per language; `kinds`: only for topics of these kinds. */
    endings: Record<"de" | "en", { ending: string; kinds?: string[] }[]>;
    /** What must be left of a word after cutting an ending. */
    minStem: number;
    /** The subject in a German compound ("Verkehrsunfall", "Lawinengefahr"); lengths in letters. */
    compounds: {
      /** What must stand before the last word, and how long that is at least. */
      minFront: number;
      minEnd: number;
      /** How long the first word must be, and what must follow it. */
      minStart: number;
      minRest: number;
      /** What the last word takes on in a sentence … */
      endings: string[];
      /** … and the first one before the next. */
      links: string[];
      /** Words that mean something else at the end: "Regierungsbildung" is no education, "Referenten" get no pension. */
      notAsEnd: string[];
    };
    /** Kinds that never are the second half of a hyphenated word ("Jean-Claude"). */
    neverAfterHyphen: string[];
    /** A story about something under these topics means the team when it names a town. */
    teamRoots: string[];
    /** Kinds of topics that count when only the first sentence of the teaser names them. */
    teaserKinds: string[];
    /** Topics whose names are figures of speech too often to count when they are named only once. */
    needSupport: string[];
  };
  /** topics/tagStatistics.ts */
  statistics: {
    /** Counts halve in this many days, so a topic nobody writes about any more fades away. */
    halfLifeDays: number;
    /** Entries whose decayed count falls below this are dropped. */
    minCount: number;
    /** An unknown tag only one outlet uses, on at least this share of its stories, is house style, no topic. */
    boilerplateShare: number;
    /** … judged once this many of the outlet's stories were seen. */
    boilerplateMinStories: number;
    /** An unknown word becomes a topic once this many outlets use it … */
    minOutlets: number;
    /** … or a single one this often. */
    minDfOneOutlet: number;
    related: {
      /** Stories two topics must share, and in how many outlets. */
      minTogether: number;
      minOutlets: number;
      /** How many times more often than each outlet's own habits explain. */
      minLift: number;
      /** Related topics kept per topic. */
      max: number;
    };
  };
  /** topics/WikipediaLookup.ts */
  lookup: {
    /** Ask Wikipedia about tags the dictionary doesn't know. Off: nothing is ever sent. */
    enabled: boolean;
    /** The API of one language's Wikipedia; `{lang}` is filled in. */
    endpoint: string;
    /** Languages asked in; tags in others are asked for in the first one. */
    languages: string[];
    /** Titles per request (the API takes 50). */
    batchSize: number;
    maxRequestsPerRun: number;
    maxRequestsPerDay: number;
    /** Only tags seen on this many stories are asked about. */
    minDf: number;
    timeoutMs: number;
    /** Seconds of server lag above which Wikipedia is asked to turn us away. */
    maxlagSeconds: number;
    /** How long an answer is kept. */
    ttlMs: number;
    /** How long "there is no such article" is kept. */
    negativeTtlMs: number;
    maxEntries: number;
    /** What an article's one-line description says about it: the first match names the kind and the broader topic. */
    descriptions: { pattern: string; kind: string; parent: string | null }[];
  };
}

export const DEFAULT_TOPICS: TopicsConfig = {
  MIN_TAG_DF: 3,
  text: {
    minChars: 2,
    maxChars: 60,
    maxWords: 7,
    framingPattern: "^(?:schwerpunkt|thema|dossier|category|topic|tag|location)\\s*[:\\s]\\s*(?=\\S)",
    trailingYearPattern: "[\\s_-]*(?<!\\d)(?:19|20)\\d\\d$",
    codePattern:
      "^(?!category:|topic:|tag:|location:|thema:)[a-z]{2,20}:\\S|==?$|^(?:package|stream|eoy)-|^\\d+[.:-]?\\d*\\s*(?:uhr)?$|^\\d+\\+?-\\d+$|^paywall-|^(?:heute|today)\\s*\\d",
    notTopics: [
      "abo", "actualidad", "actualite", "actualites", "affaires", "aktuell", "aktuelle", "aktuelles",
      "alert", "allarticles", "allgemein", "analyse", "analysen", "analysis", "archiv", "archive",
      "archives", "article", "articlepost", "articles", "articletype", "artikel", "audio", "beitraege",
      "beitrag", "beitrage", "bestof", "bilder", "bildergalerie", "billet", "blickpunkt", "blog", "blogs",
      "breaking", "breakingnews", "buntes", "category", "chroniques", "chroniqus", "column", "contigo",
      "day", "dertag", "deutsch", "deutschlandundwelt", "deutschlandwelt", "dielageamabend",
      "dielageammorgen", "dienstag", "dimanche", "domingo", "donnerstag", "dossier", "dossiers",
      "eilmeldung", "empfehlung", "empfehlungen", "english", "enquetes", "enqutes", "epaper", "exclusive",
      "exklusiv", "factiva", "feature", "features", "focus", "fokus", "fotos", "fotostrecke", "freitag",
      "friday", "frontpage", "galerie", "gallery", "general", "gestern", "global", "heute", "hintergrund",
      "home", "homepage", "inbrief", "infografik", "inland", "interview", "interviews", "jahresruckblick",
      "jahresruckblick2026", "jahresrueckblick", "jahresrueckblick2026", "jeudi", "journal", "jueves",
      "juves", "kurzmeldung", "kurzmeldungen", "kurznachrichten", "language", "latestnews", "leben",
      "lesestuckrechercheundreportage", "lesestueckrechercheundreportage", "leute", "live", "liveblog",
      "livestream", "liveticker", "local", "lokal", "lokales", "lokalnachrichten", "long", "longform",
      "longread", "lundi", "lunes", "magazin", "magazine", "mardi", "martes", "medium", "meldungen",
      "mercredi", "miercoles", "misc", "mittwoch", "monday", "montag", "morgen", "nachrichten", "national",
      "nationales", "news", "newsblog", "newsletter", "newsletters", "newsticker", "noticias", "notizie",
      "pagetype", "panorama", "partner", "paywall", "pensamiento", "people", "personalien", "photos", "plus",
      "podcast", "podcasts", "premium", "presse", "pressemitteilung", "print", "prominente", "quiz",
      "raetsel", "ratgeber", "ratsel", "region", "regional", "regionales", "regionen", "report", "reportage",
      "reportagen", "reportageundrecherche", "reports", "sabado", "samedi", "samstag", "saturday",
      "schlagzeilen", "schwerpunkt", "serie", "serien", "service", "short", "shortform", "smartnews",
      "socialauswahl", "socialflow", "sonntag", "sonstiges", "special", "spezial", "startseite", "stories",
      "story", "storytype", "subject", "sunday", "tag", "tagesstart", "tageszusammenfassung", "tags",
      "thema", "themen", "thursday", "ticker", "time", "topic", "topics", "topnews", "topposts",
      "topstories", "topstory", "tribunes", "tuesday", "tusday", "uberblick", "ueberblick", "umfrage",
      "uncategorized", "unkategorisiert", "update", "updates", "vendredi", "vermischtes", "verschiedenes",
      "video", "videonews", "videos", "viernes", "voices", "vorort", "wednesday", "zeitung",
      "zusammenfassung",
    ],
    minOutletName: 4,
    secondLevelDomains: ["ac", "co", "com", "gov", "net", "or", "org"],
    endings: { de: ["innen", "en", "er", "es", "e", "n", "s"], en: ["es", "s"], fr: ["s", "x"], es: ["es", "s"] },
    minStem: 5,
  },
  dictionary: { url: "./topics/topics.txt", sliceMs: 12 },
  places: { politicalRoots: ["politics", "conflict"], maxNameWords: 4, minStem: 5 },
  inText: {
    enabled: true,
    maxTopics: 5,
    maxNameWords: 6,
    minWordChars: 5,
    minAcronymChars: 4,
    articles: ["die", "der", "the"],
    endings: {
      de: [
        { ending: "s" },
        { ending: "er", kinds: ["place"] },
        { ending: "en", kinds: ["subject"] },
        { ending: "n", kinds: ["subject"] },
        { ending: "e", kinds: ["subject"] },
        { ending: "es", kinds: ["subject"] },
        { ending: "innen", kinds: ["subject"] },
      ],
      en: [{ ending: "s" }, { ending: "es", kinds: ["subject"] }],
    },
    minStem: 4,
    compounds: { minFront: 4, minEnd: 5, minStart: 6, minRest: 4, endings: ["s", "es", "n", "en", "e"], links: ["s", "es", "n", "en"], notAsEnd: ["bildung", "renten"] },
    neverAfterHyphen: ["person", "product", "work"],
    teamRoots: ["sports"],
    teaserKinds: ["person"],
    needSupport: ["Haushund", "Hauskatze"],
  },
  statistics: {
    halfLifeDays: 21,
    minCount: 0.25,
    boilerplateShare: 0.1,
    boilerplateMinStories: 20,
    minOutlets: 2,
    minDfOneOutlet: 12,
    related: { minTogether: 3, minOutlets: 2, minLift: 3, max: 5 },
  },
  lookup: {
    enabled: false,
    endpoint: "https://{lang}.wikipedia.org/w/api.php",
    languages: ["de", "en", "fr", "es", "it"],
    batchSize: 50,
    maxRequestsPerRun: 2,
    maxRequestsPerDay: 12,
    minDf: 3,
    timeoutMs: 15_000,
    maxlagSeconds: 5,
    ttlMs: 180 * 24 * 60 * 60 * 1000,
    negativeTtlMs: 30 * 24 * 60 * 60 * 1000,
    maxEntries: 4000,
    descriptions: [
      { pattern: "politiker|staatspräsident|ministerpräsident|bundeskanzler|politician|president of|prime minister|chancellor|diplomat|minister\\b", kind: "person", parent: "politics" },
      { pattern: "(?:fußball|handball|basketball|hockey|tennis|volleyball|football|soccer|rugby|ski|schach|golf)\\w*(?:spieler|trainer|fahrer|torwart| player| coach| manager)|athlet|sportler|rennfahrer|racing driver|skier|swimmer|schwimmer|boxer", kind: "person", parent: "sports" },
      { pattern: "schauspieler|sänger|musiker|schriftsteller|regisseur|autor\\b|rapper|\\bactor\\b|actress|singer|musician|writer|filmmaker|film director|author|moderator|presenter|comedian|kabarettist", kind: "person", parent: "culture" },
      { pattern: "unternehmer|manager|entrepreneur|business(?:man|woman|person)|executive\\b(?! department)|investor", kind: "person", parent: "business" },
      { pattern: "wissenschaftler|physiker|chemiker|biologe|informatiker|historiker|mathematiker|scientist|physicist|chemist|biologist|historian|economist|ökonom(?:in)?\\b", kind: "person", parent: "science" },
      { pattern: "bischof|papst|theologe|bishop|pope|theologian", kind: "person", parent: "Religion" },
      { pattern: "journalist", kind: "person", parent: "culture" },
      { pattern: "(?:fußball|sport|eishockey|handball|basketball)\\w*(?:verein|club|klub|mannschaft|verband|liga)|(?:football|hockey|basketball|sports) (?:club|team|league|association)", kind: "org", parent: "sports" },
      { pattern: "partei\\b|political party|ministerium|behörde|ministry|government agency|executive department|regierung\\b", kind: "org", parent: "politics" },
      { pattern: "zeitung|zeitschrift|rundfunk|fernsehsender|newspaper|magazine|broadcaster|television (?:channel|network)|nachrichtenagentur|news agency", kind: "org", parent: null },
      { pattern: "(?:software|internet|technologie|halbleiter)\\w*(?:unternehmen|konzern|hersteller)|(?:technology|software|semiconductor|internet) company", kind: "org", parent: "technology" },
      { pattern: "unternehmen\\b|konzern|hersteller|company|corporation|manufacturer", kind: "org", parent: "business" },
      { pattern: "betriebssystem|programmiersprache|software|messenger|webbrowser|operating system|programming language|social networking|smartphone|chatbot", kind: "product", parent: "technology" },
      { pattern: "\\bkrieg|\\bschlacht|militär|\\bwar\\b|\\bbattle|military operation", kind: "event", parent: "conflict" },
      { pattern: "wahl\\b|election", kind: "event", parent: "politics" },
      { pattern: "spielfilm|fernsehserie|roman\\b|album|film by|television series|novel|computerspiel|video game", kind: "work", parent: "culture" },
      { pattern: "krankheit|infektion|disease|infection|medikament|medication", kind: "subject", parent: "health" },
      { pattern: "\\b(?:stadt|gemeinde|ort|stadtteil|landkreis|kreis|bundesland|kanton|region|insel|fluss|berg|staat)\\b|\\b(?:city|town|village|municipality|district|county|state|country|island|river|mountain)\\b", kind: "place", parent: null },
    ],
  },
};
