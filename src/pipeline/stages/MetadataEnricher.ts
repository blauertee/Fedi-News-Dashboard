import type { NetFacade } from "../../platform/net/NetFacade.js";
import type { ContentKind } from "../../domain/models.js";
import { createLogger } from "../../util/log.js";

const log = createLogger("enrich");

export interface PageMetadata {
  title?: string;
  description?: string;
  imageUrl?: string;
  section?: string;
  /**
   * The content kind the page's structured data confirms (`og:type` /
   * JSON-LD `@type`), or null if it identifies as neither an article nor a
   * video. Used to prune link-card candidates that aren't really articles.
   */
  contentKind: ContentKind | null;
  /**
   * All raw topic signals harvested for this item, before normalization:
   * JSON-LD `keywords`/`about`, Open Graph `article:tag`/`article:section`, and
   * `keywords`/`news_keywords` metas. Turned into normalized topic ids
   * downstream by `TagNormalizer` / `TopicTagger`.
   */
  tags: string[];
}

/** JSON-LD @types that confirm an article. */
const ARTICLE_LD_TYPES = new Set([
  "Article",
  "NewsArticle",
  "ReportageNewsArticle",
  "BlogPosting",
]);

/** JSON-LD @types that confirm a video. */
const VIDEO_LD_TYPES = new Set(["VideoObject"]);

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
    const out: PageMetadata = { tags: [], contentKind: null };
    const tags = new Set<string>();

    // 1. JSON-LD — richest. Provides the singletons, the content kind, most tags.
    const ld = parseJsonLd(doc);
    if (ld) {
      out.title ??= ld.headline;
      out.description ??= ld.description;
      out.imageUrl ??= ld.image;
      out.section ??= ld.section;
      out.contentKind = ld.kind ?? null;
      ld.tags.forEach((t) => tags.add(t));
    }

    // og:type confirms the kind when JSON-LD didn't.
    if (out.contentKind === null) out.contentKind = ogKind(doc);

    // Fediverse-native objects (Pixelfed/Mastodon/WriteFreely/…) expose an
    // ActivityPub representation and declare og:type=article, but they are
    // social posts, not external news — so don't let them count as articles.
    // Federated *videos* (PeerTube) are real content and stay.
    if (out.contentKind !== "video" && isFediverseObject(doc)) {
      out.contentKind = null;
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

/**
 * Whether the page is a Fediverse-native object, i.e. it advertises its own
 * ActivityPub representation. Real news pages never do; Pixelfed/Mastodon/etc.
 * posts always do.
 */
function isFediverseObject(doc: Document): boolean {
  return (
    doc.querySelector('link[type="application/activity+json"]') !== null ||
    doc.querySelector('link[rel="alternate"][type^="application/activity"]') !== null
  );
}

/** Content kind from `og:type` (`article`, or any `video.*`). */
function ogKind(doc: Document): ContentKind | null {
  const type = ogContent(doc, "og:type")?.toLowerCase();
  if (type === "article") return "article";
  if (type?.startsWith("video")) return "video";
  return null;
}

interface LdResult {
  headline?: string;
  description?: string;
  image?: string;
  section?: string;
  kind?: ContentKind;
  tags: string[];
}

type LdNode = Record<string, unknown>;

function parseJsonLd(doc: Document): LdResult | null {
  const result: LdResult = { tags: [] };
  let hasArticle = false;
  let hasVideo = false;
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
      const types = ldTypes(node);
      const isArticle = types.some((t) => ARTICLE_LD_TYPES.has(t));
      const isVideo = types.some((t) => VIDEO_LD_TYPES.has(t));
      if (!isArticle && !isVideo) continue;
      hasArticle ||= isArticle;
      hasVideo ||= isVideo;
      result.headline ??= asString(node["headline"] ?? node["name"]);
      result.description ??= asString(node["description"]);
      result.image ??= firstImage(node["image"] ?? node["thumbnailUrl"]);
      result.section ??= asString(node["articleSection"]);
      result.tags.push(...ldKeywords(node["keywords"]), ...ldAbout(node["about"]));
    }
  }
  if (!hasArticle && !hasVideo) return null;
  // An article that embeds a video is still an article.
  result.kind = hasArticle ? "article" : "video";
  return result;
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
