/**
 * The topic vocabulary is **open and learned**, not a fixed list. Topics come
 * from each item's own metadata (hashtags, Open Graph, JSON-LD, IPTC); what
 * belongs under what comes from the shipped dictionary (see docs/TOPICS.md and
 * `src/topics/`).
 *
 * The tree is *seeded* with the stable top-level categories below so it is
 * legible from the first post, but it is not closed: a topic that belongs to
 * none of them stands on its own.
 */

/**
 * What publishers call the subjects on their own pages: "Wirtschaft", "Wissen", "Kultur", "Sport" and their
 * kin (`pipeline.sectionClassifier.aliases`). Broader than a root: under "Wissen" they file technology
 * and health as well.
 */
export type SubjectRubric = "economy" | "science" | "culture" | "sport";

/** A top-level category of the topic tree. */
export interface TopicRoot {
  id: TopicId;
  /** Which rubric publishers file its stories under. Every root has one that isn't `byCountry`: those can be sections of the page. */
  rubric?: SubjectRubric;
  /** A story of that rubric is this one's, unless its topics name another root of the same rubric. */
  isWhole?: true;
  /**
   * A subject of its own, but not one readers look for under its own name: they look under the
   * country it happened in. Newsrooms do the same: of the stories of December 2026 that had a
   * section, 88 to 100 % of those on these four stood under home news or news from abroad, and at most
   * 52 % of those on business, culture, science, technology or sport. And of the stories nobody had
   * filed, 74 % came to stand where a reader looks for them when these four went to their country, and
   * 38 % when the four had sections of their own (docs/TOPICS.md §3.4). Said here and not worked
   * out, because the numbers alone don't draw the line: newsrooms file the weather by country as well.
   */
  byCountry?: true;
  /** Something that happens at a place: it is news of there, whoever talks about it at home. A matter of politics or of the courts may be two countries'. */
  isEvent?: true;
  /**
   * The dictionary files companies and their products here by their industry. One alone says who is in the story, not what it is
   * about: an accident in a Mercedes is no business news. (A football club is about football.)
   */
  byIndustry?: true;
}

/**
 * The roots, in a fixed order. They are the IPTC's top subjects as far as a general reader would accept them as
 * the name of a section (docs/TOPICS.md §3.4). Structural: the dictionary is built for exactly
 * these (`BRANCH` in scripts/dev/topics/curated.mjs), and `scripts/topics.test.mjs` holds the two together.
 * How they are called, the dictionary says (`topicLabel`).
 *
 * The page's sections stand in this order, whichever of them an edition has (`ui/editionLogic`).
 */
export const TOPIC_ROOTS: readonly TopicRoot[] = [
  { id: "politics", byCountry: true },
  { id: "business", rubric: "economy", isWhole: true, byIndustry: true },
  { id: "Arbeit (Sozialwissenschaften)", rubric: "economy" },
  { id: "technology", rubric: "science", byIndustry: true },
  { id: "science", rubric: "science", isWhole: true },
  { id: "health", rubric: "science" },
  { id: "environment", rubric: "science" },
  { id: "Wetter", rubric: "science" },
  { id: "culture", rubric: "culture", isWhole: true },
  { id: "Religion", rubric: "culture" },
  { id: "Ausbildung", rubric: "culture" },
  { id: "sports", rubric: "sport", isWhole: true },
  { id: "justice", byCountry: true },
  { id: "conflict", byCountry: true, isEvent: true },
  { id: "disaster", byCountry: true, isEvent: true },
];

/** Their ids. */
export const SEED_TOPIC_ROOTS: readonly TopicId[] = TOPIC_ROOTS.map((r) => r.id);

/** The roots that can be sections of the page, in its order. */
export const SUBJECT_ROOTS: readonly TopicId[] = TOPIC_ROOTS.filter((r) => !r.byCountry).map((r) => r.id);

/** The root a story of a rubric belongs to if its topics say nothing more precise. */
export function wholeOf(rubric: SubjectRubric): TopicId {
  return TOPIC_ROOTS.find((r) => r.rubric === rubric && r.isWhole)!.id;
}

/**
 * A topic's identity (`topics/TopicLinker`): for one the dictionary or Wikipedia
 * knows, its article's title in the German Wikipedia (`Künstliche Intelligenz`,
 * from whichever language and spelling it was tagged); for the oldest roots, a short id
 * (`politics`); for any other tag, its letters (`doppelhaushalt`). Open set, so a plain
 * string alias rather than a closed union. Show it with `topicLabel(id)`.
 */
export type TopicId = string;

/** A node in the derived topic tree. */
export interface TopicNode {
  id: TopicId;
  /** Human-friendly display label, e.g. "Social Democrats". */
  label: string;
  /** Parents after tree reduction (usually one; empty for a root). */
  parents: TopicId[];
  children: TopicId[];
  /** Document frequency: how many recent items carry this topic (older ones count less). */
  df: number;
  /** Per-topic affinity on a −1..1 scale (0 = neutral, +1 loved, −1 hidden).
   *  Learned from opens / dismissals and settable in the Interests dialog. */
  interest: number;
  /** When true, automatic learning leaves this topic's `interest` untouched
   *  (the user pinned it via the lock toggle). */
  locked: boolean;
}

/** The derived hierarchy, keyed by topic id. */
export type TopicTree = Record<TopicId, TopicNode>;

/** Whether `id` is one of the seeded top-level roots. */
export function isSeedRoot(id: TopicId): boolean {
  return SEED_TOPIC_ROOTS.includes(id);
}
