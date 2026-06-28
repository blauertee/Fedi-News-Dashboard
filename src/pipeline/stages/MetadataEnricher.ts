import type { NetFacade } from "../../platform/net/NetFacade.js";
import type { Topic } from "../../domain/taxonomy.js";

export interface PageMetadata {
  title?: string;
  description?: string;
  imageUrl?: string;
  section?: string;
  tags: string[];
  /** A topic hint extracted from structured data, if any. */
  topicHint?: Topic;
}

/**
 * Pipeline stage 4. Reverse-fetches the linked page and parses richest-wins:
 * JSON-LD > Open Graph > IPTC. The card already covers display fields, so this
 * mainly recovers section/tags/topic and confirms type. Render from the card
 * immediately; upgrade the tile when this resolves.
 */
export class MetadataEnricher {
  constructor(private readonly net: NetFacade) {}

  async enrich(_url: string): Promise<PageMetadata> {
    void this.net;
    throw new Error("MetadataEnricher.enrich not implemented (Phase 1C)");
  }
}
