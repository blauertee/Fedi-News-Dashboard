import type { NetFacade } from "../../platform/net/NetFacade.js";

export interface PageMetadata {
  title?: string;
  description?: string;
  imageUrl?: string;
  section?: string;
  /**
   * All raw topic signals harvested for this item, before normalization:
   * status hashtags, Open Graph `article:tag`/`article:section`, JSON-LD
   * `keywords`/`articleSection`/`about`, and IPTC keywords. Turned into
   * normalized topic ids downstream by `TagNormalizer` / `TopicTagger` — this
   * stage does no mapping onto a fixed set.
   */
  tags: string[];
}

/**
 * Pipeline stage 4. Reverse-fetches the linked page and parses richest-wins:
 * JSON-LD > Open Graph > IPTC. The card already covers display fields, so this
 * mainly recovers section/tags and confirms type. Render from the card
 * immediately; upgrade the tile when this resolves.
 */
export class MetadataEnricher {
  constructor(private readonly net: NetFacade) {}

  async enrich(_url: string): Promise<PageMetadata> {
    void this.net;
    throw new Error("MetadataEnricher.enrich not implemented (Phase 1C)");
  }
}
