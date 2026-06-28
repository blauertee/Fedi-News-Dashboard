import type { TopicId } from "../domain/taxonomy.js";

/**
 * Canonicalizes a raw tag (hashtag / OG / JSON-LD / IPTC keyword) into a stable
 * `TopicId`. Purely algorithmic: case-fold, strip punctuation/leading `#`, and
 * camelCase multi-word tags so trivial format variants collapse —
 * `social-democrats`, `Social Democrats`, `#socialDemocrats` all become
 * `socialDemocrats`. It also keeps the original surface form so a human-friendly
 * display `label` can be recovered for the topic node.
 *
 * No LLM by design. If too many near-synonyms survive trivial normalization
 * (e.g. "Social Democrats" vs "SPD" vs "Sozialdemokraten"), a tiny LLM/embedding
 * pass could later be added *here* to merge semantic duplicates — the rest of
 * the system is unaffected because it only ever sees the resulting `TopicId`.
 */
export class TagNormalizer {
  /** Fold one raw tag to its canonical id. */
  normalize(_rawTag: string): TopicId {
    throw new Error("TagNormalizer.normalize not implemented (Phase 1C)");
  }

  /** Normalize a tag set, dropping empties and duplicates. */
  normalizeAll(_rawTags: string[]): TopicId[] {
    throw new Error("TagNormalizer.normalizeAll not implemented (Phase 1C)");
  }

  /** Best-effort human-readable label for a normalized id. */
  labelFor(_id: TopicId): string {
    throw new Error("TagNormalizer.labelFor not implemented (Phase 1C)");
  }
}
