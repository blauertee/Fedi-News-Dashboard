import type { TopicId } from "../domain/taxonomy.js";

/**
 * Canonicalizes a raw tag (hashtag / OG / JSON-LD / IPTC keyword) into a stable
 * `TopicId`. Purely algorithmic: drop a leading `#`, split on camelCase and any
 * non-alphanumeric boundary, then re-join camelCase — so `social-democrats`,
 * `Social Democrats` and `#socialDemocrats` all collapse to `socialDemocrats`.
 *
 * No LLM by design. If too many near-synonyms survive trivial normalization
 * (e.g. "SPD" vs "Sozialdemokraten"), a tiny LLM/embedding pass could later be
 * added here to merge semantic duplicates — the rest of the system only ever
 * sees the resulting `TopicId`.
 */
export class TagNormalizer {
  /** Fold one raw tag to its canonical id (`""` if it has no usable letters). */
  normalize(rawTag: string): TopicId {
    return toCamelId(rawTag);
  }

  /** Normalize a tag set, dropping empties and duplicates (order preserved). */
  normalizeAll(rawTags: string[]): TopicId[] {
    const seen = new Set<TopicId>();
    const out: TopicId[] = [];
    for (const raw of rawTags) {
      const id = toCamelId(raw);
      if (id && !seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    }
    return out;
  }

  /** Human-readable label for a normalized id, e.g. `Social Democrats`. */
  labelFor(id: TopicId): string {
    return topicLabel(id);
  }
}

function words(raw: string): string[] {
  return raw
    .replace(/^#+/, "")
    .replace(/([\p{Ll}\p{N}])([\p{Lu}])/gu, "$1 $2")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

function toCamelId(raw: string): TopicId {
  const parts = words(raw);
  if (parts.length === 0) return "";
  const id = parts
    .map((w, i) =>
      i === 0
        ? w.toLowerCase()
        : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase(),
    )
    .join("");
  // Topic ids key plain objects (tree, df, …). A tag that spells a built-in
  // object property ("constructor", "#valueOf") would read that instead of a
  // missing entry — and the value can't be stored — so it is no topic.
  return id in Object.prototype ? "" : id;
}

/** Inverse-ish of `toCamelId` for display: `socialDemocrats` -> `Social Democrats`. */
export function topicLabel(id: TopicId): string {
  if (!id) return "";
  const spaced = id.replace(/([\p{Ll}\p{N}])([\p{Lu}])/gu, "$1 $2");
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}
