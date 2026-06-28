import type { NetFacade } from "../../platform/net/NetFacade.js";
import { createLogger } from "../../util/log.js";

const log = createLogger("enrich");

export interface PageMetadata {
  title?: string;
  description?: string;
  imageUrl?: string;
  section?: string;
  /**
   * All raw topic signals harvested for this item, before normalization:
   * JSON-LD `keywords`/`about`, Open Graph `article:tag`/`article:section`, and
   * `keywords`/`news_keywords` metas. Turned into normalized topic ids
   * downstream by `TagNormalizer` / `TopicTagger`.
   */
  tags: string[];
}

/** JSON-LD @types we treat as an article/video worth harvesting. */
const ARTICLE_LD_TYPES = new Set([
  "Article",
  "NewsArticle",
  "ReportageNewsArticle",
  "BlogPosting",
  "VideoObject",
]);

/**
 * Pipeline stage 4. Reverse-fetches the linked page and parses richest-wins:
 * JSON-LD > Open Graph > IPTC/keyword metas. The card already covers display
 * fields, so this mainly recovers section/tags; render from the card
 * immediately and upgrade the tile when this resolves.
 *
 * Parsing uses the page's `DOMParser` (the dev page is a DOM context). Phase 2
 * routes the same parse through an offscreen document on the Chrome service
 * worker; the logic here is unchanged.
 */
export class MetadataEnricher {
  constructor(private readonly net: NetFacade) {}

  async enrich(url: string): Promise<PageMetadata> {
    log.debug("enriching", { url });
    const res = await this.net.request({ url, responseType: "text", timeoutMs: 8000 });
    if (!res.ok) throw new Error(`enrich fetch failed: HTTP ${res.status}`);
    const doc = new DOMParser().parseFromString(await res.text(), "text/html");
    const meta = this.parse(doc);
    log.debug("enriched", { url, section: meta.section, tags: meta.tags.length });
    return meta;
  }

  private parse(doc: Document): PageMetadata {
    const out: PageMetadata = { tags: [] };
    const tags = new Set<string>();

    // 1. JSON-LD — richest. Provides the singletons and most tags.
    const ld = parseJsonLd(doc);
    if (ld) {
      out.title ??= ld.headline;
      out.description ??= ld.description;
      out.imageUrl ??= ld.image;
      out.section ??= ld.section;
      ld.tags.forEach((t) => tags.add(t));
    }

    // 2. Open Graph / article:* — fallback for singletons, union for tags.
    out.title ??= ogContent(doc, "og:title");
    out.description ??= ogContent(doc, "og:description");
    out.imageUrl ??= ogContent(doc, "og:image");
    out.section ??= ogContent(doc, "article:section");
    for (const el of doc.querySelectorAll<HTMLMetaElement>('meta[property="article:tag"]')) {
      const v = el.content.trim();
      if (v) tags.add(v);
    }

    // 3. IPTC / keyword metas — rare, last resort.
    out.description ??= metaName(doc, "description");
    for (const name of ["keywords", "news_keywords"]) {
      const v = metaName(doc, name);
      if (v) for (const part of v.split(",")) {
        const t = part.trim();
        if (t) tags.add(t);
      }
    }

    out.tags = [...tags];
    return out;
  }
}

function ogContent(doc: Document, property: string): string | undefined {
  const v = doc
    .querySelector<HTMLMetaElement>(`meta[property="${property}"]`)
    ?.content?.trim();
  return v || undefined;
}

function metaName(doc: Document, name: string): string | undefined {
  const v = doc
    .querySelector<HTMLMetaElement>(`meta[name="${name}"]`)
    ?.content?.trim();
  return v || undefined;
}

interface LdResult {
  headline?: string;
  description?: string;
  image?: string;
  section?: string;
  tags: string[];
}

type LdNode = Record<string, unknown>;

function parseJsonLd(doc: Document): LdResult | null {
  const result: LdResult = { tags: [] };
  let found = false;
  for (const block of doc.querySelectorAll<HTMLScriptElement>(
    'script[type="application/ld+json"]',
  )) {
    let data: unknown;
    try {
      data = JSON.parse(block.textContent ?? "");
    } catch {
      continue;
    }
    for (const node of flattenLd(data)) {
      if (!ldTypes(node).some((t) => ARTICLE_LD_TYPES.has(t))) continue;
      found = true;
      result.headline ??= asString(node["headline"] ?? node["name"]);
      result.description ??= asString(node["description"]);
      result.image ??= firstImage(node["image"] ?? node["thumbnailUrl"]);
      result.section ??= asString(node["articleSection"]);
      result.tags.push(...ldKeywords(node["keywords"]), ...ldAbout(node["about"]));
    }
  }
  return found ? result : null;
}

/** Walk arrays and `@graph` containers into a flat list of nodes. */
function flattenLd(data: unknown): LdNode[] {
  const out: LdNode[] = [];
  const visit = (v: unknown): void => {
    if (Array.isArray(v)) {
      v.forEach(visit);
      return;
    }
    if (v && typeof v === "object") {
      const node = v as LdNode;
      out.push(node);
      const graph = node["@graph"];
      if (Array.isArray(graph)) graph.forEach(visit);
    }
  };
  visit(data);
  return out;
}

function ldTypes(node: LdNode): string[] {
  const t = node["@type"];
  if (typeof t === "string") return [t];
  if (Array.isArray(t)) return t.filter((x): x is string => typeof x === "string");
  return [];
}

function asString(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

function firstImage(v: unknown): string | undefined {
  if (typeof v === "string") return v.trim() || undefined;
  if (Array.isArray(v)) {
    for (const x of v) {
      const u = firstImage(x);
      if (u) return u;
    }
    return undefined;
  }
  if (v && typeof v === "object") {
    const u = (v as LdNode)["url"];
    return typeof u === "string" ? u : undefined;
  }
  return undefined;
}

function ldKeywords(v: unknown): string[] {
  if (typeof v === "string") return v.split(",").map((s) => s.trim()).filter(Boolean);
  if (Array.isArray(v)) {
    return v.filter((x): x is string => typeof x === "string").map((s) => s.trim()).filter(Boolean);
  }
  return [];
}

function ldAbout(v: unknown): string[] {
  const names: string[] = [];
  const visit = (x: unknown): void => {
    if (Array.isArray(x)) {
      x.forEach(visit);
      return;
    }
    if (typeof x === "string") {
      if (x.trim()) names.push(x.trim());
      return;
    }
    if (x && typeof x === "object") {
      const n = (x as LdNode)["name"];
      if (typeof n === "string" && n.trim()) names.push(n.trim());
    }
  };
  visit(v);
  return names;
}
