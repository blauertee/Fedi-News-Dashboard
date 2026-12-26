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
export const SEED_TOPIC_ROOTS = [
  "world",
  "politics",
  "business",
  "technology",
  "science",
  "health",
  "environment",
  "culture",
  "sports",
  "entertainment",
  "society",
  "justice",
  "conflict",
  "disaster",
  "opinion",
  "other",
] as const;

/**
 * A topic's identity (`topics/TopicLinker`): for one the dictionary or Wikipedia
 * knows, its article's title in the German Wikipedia (`Künstliche Intelligenz`,
 * from whichever language and spelling it was tagged); for a root, its short id
 * below; for any other tag, its letters (`doppelhaushalt`). Open set, so a plain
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
export function isSeedRoot(id: string): boolean {
  return (SEED_TOPIC_ROOTS as readonly string[]).includes(id);
}
