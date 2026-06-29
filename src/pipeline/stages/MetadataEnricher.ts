import type { NetFacade } from "../../platform/net/NetFacade.js";
import type { ContentKind } from "../../domain/models.js";
import { getConfig, type AppConfig } from "../../config/Config.js";
import { createLogger } from "../../util/log.js";

const log = createLogger("enrich");

/**
 * The enricher's tunables (JSON-LD type vocabularies, caps, noise pattern) come
 * from `config.json`. The raw config is string lists; we derive `Set`s and a
 * compiled `RegExp` once per config object and memoize them, since `parse` runs
 * per page and the lookups are hot.
 */
type EnricherConfig = {
  articleTypes: Set<string>;
  videoTypes: Set<string>;
  nonTopicTypes: Set<string>;
  collectionTypes: Set<string>;
  homeLabels: Set<string>;
  noise: RegExp;
  mentionCap: number;
};

let cachedSource: AppConfig["pipeline"]["metadataEnricher"] | null = null;
let cached: EnricherConfig | null = null;

function enricherConfig(): EnricherConfig {
  const src = getConfig().pipeline.metadataEnricher;
  if (src !== cachedSource || !cached) {
    cachedSource = src;
    cached = {
      articleTypes: new Set(src.articleLdTypes),
      videoTypes: new Set(src.videoLdTypes),
      nonTopicTypes: new Set(src.nonTopicTypes),
      collectionTypes: new Set(src.collectionTypes),
      homeLabels: new Set(src.homeLabels),
      noise: new RegExp(src.noisePrefixPattern, "i"),
      mentionCap: src.mentionCap,
    };
  }
  return cached;
}

export interface PageMetadata {
  title?: string;
  description?: string;
  imageUrl?: string;
  /** The primary editorial section, if found. */
  section?: string;
  /**
   * The content kind the page's structured data confirms (`og:type` /
   * JSON-LD `@type`), or null if it identifies as neither an article nor a
   * video. Used to prune link-card candidates that aren't really articles.
   */
  contentKind: ContentKind | null;
  /**
   * Every topical signal harvested for this item, before normalization:
   * JSON-LD `articleSection`/`keywords`/`about`/`mentions`, the breadcrumb
   * trail, plus OG/`<meta>` `article:section`/`article:tag`/`parsely-*`/
   * `news_keywords`/`keywords`. Turned into normalized topic ids downstream.
   */
  tags: string[];
}

type LdNode = Record<string, unknown>;

/**
 * Pipeline stage 4. Reverse-fetches the linked page and harvests topical
 * structured data, richest-wins: JSON-LD (deep-traversed, `@id`-resolved) >
 * Open Graph / `<meta>`. See the README "Topics" section. Parsing uses the
 * page's `DOMParser` (the dev page is a DOM context); Phase 2 routes the same
 * parse through an offscreen document.
 */
export class MetadataEnricher {
  constructor(private readonly net: NetFacade) {}

  async enrich(url: string): Promise<PageMetadata> {
    log.debug("enriching", { url });
    const res = await this.net.request({
      url,
      responseType: "text",
      timeoutMs: getConfig().pipeline.metadataEnricher.fetchTimeoutMs,
    });
    if (!res.ok) throw new Error(`enrich fetch failed: HTTP ${res.status}`);
    const doc = new DOMParser().parseFromString(await res.text(), "text/html");
    const meta = parse(doc);
    log.debug("enriched", { url, section: meta.section, tags: meta.tags.length });
    return meta;
  }
}

function parse(doc: Document): PageMetadata {
  const E = enricherConfig();
  const out: PageMetadata = { tags: [], contentKind: null };
  const tags = new Set<string>();
  const add = (s: string | undefined | null): void => {
    const t = s?.trim();
    if (t) tags.add(t);
  };
  const addAll = (xs: string[]): void => xs.forEach(add);

  // --- JSON-LD: pool every node from every block, resolve @id references. ---
  const { nodes, index } = collectLdNodes(doc);
  const primary = nodes.find((n) => hasType(n, E.articleTypes)) ?? nodes.find((n) => hasType(n, E.videoTypes));

  if (primary) {
    out.title ??= asString(primary["headline"] ?? primary["name"]);
    out.description ??= asString(primary["description"]);
    out.imageUrl ??= firstImage(primary["image"] ?? primary["thumbnailUrl"]);

    const sections = ldStrings(primary["articleSection"]).flatMap(commaSplit);
    out.section ??= sections[0];
    addAll(sections);
    addAll(keywordTokens(primary["keywords"]));
    addAll(entityNames(primary["about"], index));
    addAll(entityNames(primary["mentions"], index).slice(0, E.mentionCap));

    const part = resolveNode(primary["isPartOf"] ?? primary["mainEntityOfPage"], index);
    const partName = part && hasType(part, E.collectionTypes) ? asString(part["name"]) : undefined;
    if (partName) {
      out.section ??= partName;
      add(partName);
    }
  }

  addAll(breadcrumbTrail(nodes, index, primary, out.title));

  // --- Content kind: JSON-LD, else og:type; Fediverse posts don't count. ---
  out.contentKind = poolKind(nodes) ?? ogKind(doc);
  if (out.contentKind !== "video" && isFediverseObject(doc)) out.contentKind = null;

  // --- Open Graph / <meta>: fill singletons + add tags. ---
  out.title ??= ogContent(doc, "og:title");
  out.description ??= ogContent(doc, "og:description") ?? metaName(doc, "description");
  out.imageUrl ??= ogContent(doc, "og:image");

  const ogSection =
    ogContent(doc, "og:article:section") ?? ogContent(doc, "article:section");
  if (ogSection) {
    out.section ??= ogSection;
    add(ogSection);
  }
  for (const el of metaAll(doc, 'meta[property="article:tag"], meta[property="og:article:tag"]')) {
    add(el.content);
  }
  add(metaName(doc, "parsely-section"));
  addAll(commaSplit(metaName(doc, "parsely-tags")).filter((t) => !E.noise.test(t)));
  addAll(commaSplit(metaName(doc, "news_keywords")));
  addAll(commaSplit(metaName(doc, "keywords")));

  out.tags = [...tags];
  return out;
}

/** Parse every ld+json block, deep-collect all object nodes, index by @id. */
function collectLdNodes(doc: Document): { nodes: LdNode[]; index: Map<string, LdNode> } {
  const nodes: LdNode[] = [];
  const index = new Map<string, LdNode>();
  const visit = (v: unknown): void => {
    if (Array.isArray(v)) {
      v.forEach(visit);
      return;
    }
    if (!v || typeof v !== "object") return;
    const node = v as LdNode;
    nodes.push(node);
    const id = node["@id"];
    if (typeof id === "string" && !index.has(id)) index.set(id, node);
    for (const key of Object.keys(node)) {
      if (key === "@id" || key === "@type" || key === "@context") continue;
      visit(node[key]);
    }
  };
  for (const block of doc.querySelectorAll<HTMLScriptElement>(
    'script[type="application/ld+json"]',
  )) {
    let data: unknown;
    try {
      data = JSON.parse(block.textContent ?? "");
    } catch {
      continue;
    }
    visit(data);
  }
  return { nodes, index };
}

/** A node may be an inline object or an `{"@id":…}` stub pointing into the pool. */
function resolveNode(ref: unknown, index: Map<string, LdNode>): LdNode | undefined {
  if (!ref || typeof ref !== "object" || Array.isArray(ref)) return undefined;
  const node = ref as LdNode;
  const id = node["@id"];
  const isStub = Object.keys(node).every((k) => k === "@id" || k === "@type");
  if (isStub && typeof id === "string" && index.has(id)) return index.get(id);
  return node;
}

function poolKind(nodes: LdNode[]): ContentKind | undefined {
  const E = enricherConfig();
  if (nodes.some((n) => hasType(n, E.articleTypes))) return "article";
  if (nodes.some((n) => hasType(n, E.videoTypes))) return "video";
  return undefined;
}

function breadcrumbTrail(
  nodes: LdNode[],
  index: Map<string, LdNode>,
  primary: LdNode | undefined,
  headline: string | undefined,
): string[] {
  const E = enricherConfig();
  let bc = primary ? resolveNode(primary["breadcrumb"], index) : undefined;
  if (!bc || !ldTypes(bc).includes("BreadcrumbList")) {
    bc = nodes.find((n) => ldTypes(n).includes("BreadcrumbList"));
  }
  const list = bc?.["itemListElement"];
  if (!Array.isArray(list)) return [];

  const crumbs = list
    .filter((x): x is LdNode => !!x && typeof x === "object")
    .map((el) => ({
      position: Number(el["position"]) || 0,
      name: asString(el["name"]) ?? asString(resolveNode(el["item"], index)?.["name"]),
      url: crumbUrl(el),
      hasItem: el["item"] != null,
    }))
    .filter((c): c is { position: number; name: string; url: string | undefined; hasItem: boolean } => !!c.name)
    .sort((a, b) => a.position - b.position);
  if (crumbs.length === 0) return [];

  let start = 0;
  const first = crumbs[0]!;
  if (isRootUrl(first.url) || E.homeLabels.has(first.name.toLowerCase())) start = 1;

  let end = crumbs.length;
  const last = crumbs[end - 1]!;
  if (!last.hasItem || namesMatch(last.name, headline)) end -= 1;

  if (end <= start) return [];
  return crumbs.slice(start, end).map((c) => c.name);
}

function crumbUrl(el: LdNode): string | undefined {
  const item = el["item"];
  if (typeof item === "string") return item;
  if (item && typeof item === "object") {
    const o = item as LdNode;
    return asString(o["@id"]) ?? asString(o["url"]);
  }
  return undefined;
}

function isRootUrl(u: string | undefined): boolean {
  if (!u) return false;
  try {
    const p = new URL(u).pathname;
    return p === "" || p === "/";
  } catch {
    return false;
  }
}

function namesMatch(a: string | undefined, b: string | undefined): boolean {
  return !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();
}

/** Keyword field -> tokens. Handles string / array / DefinedTerm objects, the
 *  comma + colon conventions, and drops Parse.ly editor codes. */
function keywordTokens(v: unknown): string[] {
  const E = enricherConfig();
  const out: string[] = [];
  for (const raw of ldStrings(v)) {
    for (const token of commaSplit(raw)) {
      if (E.noise.test(token)) continue;
      if (token.includes(":")) {
        for (const seg of token.split(":")) {
          const s = seg.trim();
          if (s) out.push(s);
        }
      } else {
        out.push(token);
      }
    }
  }
  return out;
}

/** about/mentions -> entity names; skip page/plumbing types, resolve stubs. */
function entityNames(v: unknown, index: Map<string, LdNode>): string[] {
  const E = enricherConfig();
  const out: string[] = [];
  const visit = (x: unknown): void => {
    if (Array.isArray(x)) {
      x.forEach(visit);
      return;
    }
    if (typeof x === "string") {
      if (x.trim()) out.push(x.trim());
      return;
    }
    if (x && typeof x === "object") {
      const node = resolveNode(x, index) ?? (x as LdNode);
      if (ldTypes(node).some((t) => E.nonTopicTypes.has(t))) return;
      const name = asString(node["name"]);
      if (name) out.push(name);
    }
  };
  visit(v);
  return out;
}

/** Collect plain strings from a value that may be a string, an array, or
 *  objects carrying a `name`. */
function ldStrings(v: unknown): string[] {
  const out: string[] = [];
  const visit = (x: unknown): void => {
    if (Array.isArray(x)) {
      x.forEach(visit);
      return;
    }
    if (typeof x === "string") {
      if (x.trim()) out.push(x.trim());
      return;
    }
    if (x && typeof x === "object") {
      const n = asString((x as LdNode)["name"]);
      if (n) out.push(n);
    }
  };
  visit(v);
  return out;
}

function commaSplit(v: string | undefined): string[] {
  if (!v) return [];
  return v.split(",").map((s) => s.trim()).filter(Boolean);
}

function hasType(node: LdNode, set: Set<string>): boolean {
  return ldTypes(node).some((t) => set.has(t));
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

function ogContent(doc: Document, property: string): string | undefined {
  const v = doc
    .querySelector<HTMLMetaElement>(`meta[property="${property}"]`)
    ?.content?.trim();
  return v || undefined;
}

function metaName(doc: Document, name: string): string | undefined {
  const v = doc.querySelector<HTMLMetaElement>(`meta[name="${name}"]`)?.content?.trim();
  return v || undefined;
}

function metaAll(doc: Document, selector: string): HTMLMetaElement[] {
  return Array.from(doc.querySelectorAll<HTMLMetaElement>(selector));
}

/** Content kind from `og:type` (`article`, or any `video.*`). */
function ogKind(doc: Document): ContentKind | null {
  const type = ogContent(doc, "og:type")?.toLowerCase();
  if (type === "article") return "article";
  if (type?.startsWith("video")) return "video";
  return null;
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
