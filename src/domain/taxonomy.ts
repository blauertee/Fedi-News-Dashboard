/**
 * The topic vocabulary is **open and learned**, not a fixed list. Topics are
 * normalized tag ids harvested from each item's own metadata (hashtags, Open
 * Graph, JSON-LD, IPTC) and arranged into a tree by co-occurrence (see the
 * README "Topics" section and `src/topics/`).
 *
 * The hierarchy is *seeded* with the stable top-level categories below so the
 * pool is legible from the first post, but it is not closed: new roots and
 * children emerge from the data as tags are observed.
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
  "opinion",
  "other",
] as const;

/**
 * A topic is the canonical (camelCase) form of a tag, e.g. `socialDemocrats`.
 * Open set — any normalized tag can be a topic, so this is a plain string alias
 * rather than a closed union. See `TagNormalizer`.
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
  /** Document frequency: how many items have carried this topic. */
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
