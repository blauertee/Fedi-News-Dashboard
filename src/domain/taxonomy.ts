/**
 * The fixed topic taxonomy. Publisher tags are inconsistent across outlets, so
 * everything is mapped onto this closed set to make topics comparable (see
 * README "Topic classification").
 */
export const TOPIC_TAXONOMY = [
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

export type Topic = (typeof TOPIC_TAXONOMY)[number];

export function isTopic(value: string): value is Topic {
  return (TOPIC_TAXONOMY as readonly string[]).includes(value);
}
