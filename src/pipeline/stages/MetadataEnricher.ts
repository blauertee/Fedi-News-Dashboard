import type { NetFacade } from "../../platform/net/NetFacade.js";
import type { ContentKind } from "../../domain/models.js";
import { getConfig, type AppConfig } from "../../config/Config.js";
import { createLogger } from "../../util/log.js";
import { declaredTime } from "../../util/age.js";
import { hostMatches } from "../../util/url.js";
import { decodeEntities } from "../statusLinks.js";
import { parseDuration, type PageVideo, type PageVideoRef } from "../VideoResolver.js";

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
  sectionMetaNames: string[];
  headlineMaxChars: number;
  dateMetaNames: string[];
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
      sectionMetaNames: src.sectionMetaNames,
      headlineMaxChars: src.headlineMaxChars,
      dateMetaNames: getConfig().pipeline.sources.claim.dateMetaNames,
    };
  }
  return cached;
}

export interface PageMetadata {
  /** Two-letter language the page says it is in (`<html lang>`). */
  language?: string;
  /**
   * Everything the page declares about its language, as written, most reliable
   * first: the article's JSON-LD `inLanguage`, `og:locale`, `<html lang>`,
   * `content-language`. Read by `pipeline/storyLanguage`.
   */
  languages?: string[];
  title?: string;
  description?: string;
  imageUrl?: string;
  /** The primary editorial section, if found. */
  section?: string;
  /** The article node's JSON-LD `articleSection` values, as written. */
  ldSections: string[];
  /** The breadcrumb trail, root first, without the home page and the headline. */
  breadcrumb: string[];
  /** Sections named by `<meta>` (`metadataEnricher.sectionMetaNames`). */
  metaSections: string[];
  /** The article node's JSON-LD types (`["OpinionNewsArticle"]`). */
  ldTypes: string[];
  /** The types of the page's outermost JSON-LD nodes, and of what they say they are about. */
  pageTypes: string[];
  /** `og:type`, lower case. */
  ogType?: string;
  /** The software that made the page, as it calls itself. */
  generator?: string;
  /** Whether it says when it was published, in JSON-LD or `<meta>`; `hasMetaDate`: in the latter. */
  isDated: boolean;
  hasMetaDate: boolean;
  /** When that was (ISO 8601), if it can be read (`util/age.declaredTime`). */
  publishedAt?: string;
  /** The JSON-LD type of the article's publisher ("Organization", "Person"). */
  publisherType?: string;
  /** What the page calls its site: `og:site_name`, then that publisher's name (`pipeline/outletName`). */
  siteNames?: string[];
  /**
   * Whether the page says it can be read without paying
   * (`article:content_tier`, else JSON-LD `isAccessibleForFree`); absent when
   * it doesn't say, or says "metered".
   */
  freeToRead?: boolean;
  /** Set when the page carries its publisher's own subscriber mark (`storyFlagger.paywallPageMarkers`). */
  paywalled?: true;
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
   * `news_keywords`/`keywords`, and the tag lists of `metadataEnricher.tagLists`.
   * Turned into normalized topic ids downstream.
   */
  tags: string[];
  /**
   * The page's video, as it describes it for players and link previews:
   * `og:video*`, `twitter:player*` and JSON-LD `VideoObject` (`embedUrl`,
   * `contentUrl`, size, duration, thumbnail). Raw strings — `VideoResolver`
   * decides what of it may play. Absent when the page names no video.
   */
  video?: PageVideo;
}

/** What `enrich` found: the page's metadata and the address it was finally read from. */
export interface EnrichedPage {
  meta: PageMetadata;
  /** After redirects — a shortened link's real target. */
  finalUrl: string;
}

/** The page couldn't be read. */
export class EnrichError extends Error {
  constructor(
    message: string,
    /** The address that answered, after redirects; absent for a consent page. */
    readonly finalUrl?: string,
    /** The HTTP status, when that is what went wrong. */
    readonly status?: number,
  ) {
    super(message);
    this.name = "EnrichError";
  }
}

type LdNode = Record<string, unknown>;

/**
 * Pipeline stage 4. Reverse-fetches the linked page and harvests topical
 * structured data, richest-wins: JSON-LD (deep-traversed, `@id`-resolved) >
 * Open Graph / `<meta>`. See the README "Topics" section. Parsing uses the
 * page's `DOMParser` (the dev page is a DOM context); Phase 2 routes the same
 * parse through an offscreen document.
 *
 * **Bounded download.** The page is fetched through the scrape pool with a hard
 * byte cap (`maxBytes`, default 1 MiB of decoded HTML) and an early stop: the
 * read ends as soon as `</head>` has been seen *and* the JSON-LD needed for a
 * full harvest is in hand (`metadataProbe`). Everything Open Graph / `<meta>`
 * lives in the head; JSON-LD may sit in the body (many CMSs emit it next to the
 * article or at the end of `<body>`), so without a complete article node the
 * read continues through the body up to the cap. The cap is sized to hold the
 * whole document of typical news article pages (a few hundred KB of HTML; the
 * heaviest mainstream pages run around 1 MB), so body JSON-LD isn't lost,
 * while a pathological page (multi-MB live blog, a mislabelled binary) can't
 * stall a weak machine. A truncated document still parses — `DOMParser` is
 * lenient and an unfinished JSON-LD block is skipped like any malformed one.
 */
export class MetadataEnricher {
  constructor(private readonly net: NetFacade) {}

  async enrich(url: string): Promise<EnrichedPage> {
    log.debug("enriching", { url });
    const { fetchTimeoutMs, maxBytes, consentUrlPatterns } = getConfig().pipeline.metadataEnricher;
    const res = await this.net.scrape({
      url,
      responseType: "text",
      timeoutMs: fetchTimeoutMs,
      maxBytes,
      readUntil: metadataProbe(),
    });
    const finalUrl = res.finalUrl || url;
    if (consentUrlPatterns.some((p) => new RegExp(p, "i").test(finalUrl))) {
      throw new EnrichError("the site answered with its cookie-consent page");
    }
    if (!res.ok) throw new EnrichError(`enrich fetch failed: HTTP ${res.status}`, finalUrl, res.status);
    const html = await res.text();
    const doc = new DOMParser().parseFromString(html, "text/html");
    const meta = parsePage(doc);
    if (hasPaywallMark(html, finalUrl)) meta.paywalled = true;
    meta.tags = [...new Set([...meta.tags, ...listedTags(html, finalUrl)])];
    log.debug("enriched", { url, section: meta.section, tags: meta.tags.length });
    return { meta, finalUrl };
  }
}

/** Whether the page source carries its publisher's own mark for subscriber stories. */
export function hasPaywallMark(html: string, url: string): boolean {
  return getConfig().pipeline.storyFlagger.paywallPageMarkers.some(
    ({ host, pattern }) => hostMatches(url, [host]) && new RegExp(pattern).test(html),
  );
}

/**
 * The tags a site shows its readers but not machines: the links of the "Related
 * topics" under its articles (`metadataEnricher.tagLists`). Such a page has no
 * keywords in its JSON-LD either, so it was read to the end anyway.
 */
export function listedTags(html: string, url: string): string[] {
  const lists = getConfig()
    .pipeline.metadataEnricher.tagLists.filter(({ host }) => hostMatches(url, [host]))
    .flatMap(({ pattern }) => html.match(new RegExp(pattern, "g")) ?? []);
  const links = lists.flatMap((list) => [...list.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a\s*>/gi)]);
  return [...new Set(links.map((m) => plainText(m[1])).filter((t): t is string => t !== undefined))];
}

/**
 * A stateful early-stop predicate for a streamed page read: `true` once the
 * text read so far contains `</head>` **and** a complete JSON-LD block with an
 * article/video node that is "topically complete" — it carries
 * `articleSection`/`keywords` itself, or a `BreadcrumbList` has been seen too
 * (the two things a later body block could still add). Scans incrementally (each
 * call only looks at text after the last complete block), so a 1 MB read costs
 * one pass, not one per chunk.
 */
export function metadataProbe(): (soFar: string) => boolean {
  const E = enricherConfig();
  const blockRe = /<script\b[^>]*\btype\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script\s*>/gi;
  let scanFrom = 0;
  let headScanFrom = 0;
  let headClosed = false;
  let primary = false;
  let topical = false;
  let breadcrumb = false;
  return (soFar: string): boolean => {
    if (!headClosed) {
      const idx = soFar.slice(headScanFrom).search(/<\/head\s*>/i);
      if (idx >= 0) headClosed = true;
      else headScanFrom = Math.max(0, soFar.length - 8); // `</head >` may straddle chunks
    }
    blockRe.lastIndex = scanFrom;
    for (let m = blockRe.exec(soFar); m; m = blockRe.exec(soFar)) {
      scanFrom = blockRe.lastIndex;
      let data: unknown;
      try {
        data = JSON.parse(m[1] ?? "");
      } catch {
        continue;
      }
      const { nodes } = poolNodes(data);
      for (const n of nodes) {
        if (ldTypes(n).includes("BreadcrumbList")) breadcrumb = true;
        if (hasType(n, E.articleTypes) || hasType(n, E.videoTypes)) {
          primary = true;
          if (n["articleSection"] != null || n["keywords"] != null) topical = true;
        }
      }
    }
    // No complete ld+json block can start before the last `</script>` seen
    // (it would have closed there and matched above), so skip that prefix on
    // the next call — keeps pages without JSON-LD from being rescanned per chunk.
    const lastClose = Math.max(soFar.lastIndexOf("</script"), soFar.lastIndexOf("</SCRIPT"));
    if (lastClose > scanFrom && soFar.indexOf(">", lastClose) >= 0) scanFrom = lastClose;
    return headClosed && primary && (topical || breadcrumb);
  };
}

/** Harvest a parsed page (exported for the browser checks of real page fixtures). */
export function parsePage(doc: Document): PageMetadata {
  const E = enricherConfig();
  const out: PageMetadata = {
    tags: [],
    contentKind: null,
    ldSections: [],
    breadcrumb: [],
    metaSections: [],
    ldTypes: [],
    pageTypes: [],
    isDated: false,
    hasMetaDate: false,
  };
  const language = /^[a-z]{2}(?=-|$)/i.exec(doc.documentElement?.lang ?? "")?.[0].toLowerCase();
  if (language) out.language = language;
  const tags = new Set<string>();
  const add = (s: string | undefined | null): void => {
    const t = s?.trim();
    if (t) tags.add(t);
  };
  const addAll = (xs: string[]): void => xs.forEach(add);

  // --- JSON-LD: pool every node from every block, resolve @id references. ---
  const { nodes, index, blocks } = collectLdNodes(doc);
  const primary = nodes.find((n) => hasType(n, E.articleTypes)) ?? nodes.find((n) => hasType(n, E.videoTypes));
  out.pageTypes = [...new Set(outermost(blocks).flatMap(ldTypes))];
  const metaDates = E.dateMetaNames.flatMap((name) => metaAny(doc, name) ?? []);
  out.hasMetaDate = metaDates.length > 0;
  const ldDate = asString(primary?.["datePublished"] ?? primary?.["uploadDate"]);
  out.isDated = out.hasMetaDate || ldDate !== undefined;
  const publishedAt = [ldDate, ...metaDates].map(declaredTime).find((d) => d !== null);
  if (publishedAt) out.publishedAt = publishedAt;
  const ogType = ogContent(doc, "og:type")?.toLowerCase();
  if (ogType) out.ogType = ogType;
  const generator = metaName(doc, "generator");
  if (generator) out.generator = generator;

  const [publisher] = [primary?.["publisher"]].flat().map((p) => resolveNode(p, index));
  const siteNames = [ogContent(doc, "og:site_name"), plainText(asString(publisher?.["name"]))].filter((n): n is string => !!n);
  if (siteNames.length > 0) out.siteNames = siteNames;

  if (primary) {
    // JSON-LD isn't HTML, yet some pages write it as if it were ("&quot;", "<em>MDR</em>").
    out.title = plainText(asString(primary["headline"] ?? primary["name"]));
    out.description = plainText(asString(primary["description"]));
    out.imageUrl ??= firstImage(primary["image"] ?? primary["thumbnailUrl"]);

    const sections = ldStrings(primary["articleSection"]).flatMap(commaSplit);
    out.section ??= sections[0];
    out.ldSections = sections;
    out.ldTypes = ldTypes(primary);
    const publisherType = ldTypes(publisher ?? {})[0];
    if (publisherType) out.publisherType = publisherType;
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

  const spoken = [...ldLanguages(primary), ogContent(doc, "og:locale"), doc.documentElement?.lang, contentLanguage(doc)];
  out.languages = spoken.filter((l): l is string => !!l);

  out.breadcrumb = breadcrumbTrail(nodes, index, primary, out.title);
  addAll(out.breadcrumb);

  // --- Content kind. A page that calls itself a video (`og:type video.*`) is
  //     a video; otherwise JSON-LD decides — an article node beats a
  //     VideoObject, so a news story with an embedded clip stays an article
  //     (it may still offer the clip, via `video` below) — else `og:type`.
  //     Fediverse posts don't count. ---
  const og = ogKind(doc);
  out.contentKind = og === "video" ? "video" : (poolKind(nodes) ?? og);
  if (out.contentKind !== "video" && isFediverseObject(doc)) out.contentKind = null;

  // --- Open Graph / <meta>: fill singletons + add tags. ---
  // Some CMSs put the teaser into the JSON-LD headline (br.de does); a title
  // that long is none if the page has a shorter one.
  const ogTitle = ogContent(doc, "og:title");
  if (!out.title || (out.title.length > E.headlineMaxChars && ogTitle)) out.title = ogTitle;
  // "Kicker: Headline" without a kicker leaves its colon (taz.de).
  out.title = out.title?.replace(/^[\s:|]+/, "");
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

  out.metaSections = E.sectionMetaNames.flatMap((name) => metaAny(doc, name) ?? []);
  const free = freeToRead(doc, primary);
  if (free !== undefined) out.freeToRead = free;

  out.tags = [...tags];
  const video = harvestVideo(doc, nodes);
  if (video) out.video = video;
  return out;
}

/** JSON-LD `inLanguage`: a tag, or a `Language` with the tag as its other name. */
function ldLanguages(primary: LdNode | undefined): string[] {
  const claims = [primary?.["inLanguage"]].flat();
  return claims.flatMap((l) => asString(l) ?? asString((l as LdNode | undefined)?.["alternateName"]) ?? []);
}

/** `<meta http-equiv="content-language">`, unless it lists several. */
function contentLanguage(doc: Document): string | undefined {
  const value = doc.querySelector<HTMLMetaElement>('meta[http-equiv="content-language"], meta[name="content-language"]')?.content;
  return value?.includes(",") ? undefined : value?.trim();
}

/**
 * Whether the page says the story is free. `article:content_tier` is the more
 * precise statement (`free` / `locked` / `metered`, the last meaning "free for
 * now"); JSON-LD comes as a boolean, a string or a schema.org URL.
 */
function freeToRead(doc: Document, primary: LdNode | undefined): boolean | undefined {
  const tier = metaAny(doc, "article:content_tier")?.toLowerCase();
  if (tier === "locked") return false;
  if (tier === "free") return true;
  if (tier === "metered") return undefined;
  const claim = String(primary?.["isAccessibleForFree"] ?? "").toLowerCase();
  if (/(?:^|\/)false$/.test(claim)) return false;
  if (/(?:^|\/)true$/.test(claim)) return true;
  return undefined;
}

/**
 * Collect what the page says about its video, in the priority order
 * `VideoResolver` expects: players from `og:video` (text/html),
 * `twitter:player`, then JSON-LD `embedUrl`; files from `og:video` (video/*),
 * then JSON-LD `contentUrl`. An `og:video` without a declared type goes into
 * both lists — each is filtered by its own checks later.
 */
function harvestVideo(doc: Document, nodes: LdNode[]): PageVideo | undefined {
  const E = enricherConfig();
  const embeds: PageVideoRef[] = [];
  const files: PageVideoRef[] = [];
  let width = 0;
  let height = 0;
  let durationSec = 0;
  let thumbnail: string | undefined;
  const size = (w: unknown, h: unknown): void => {
    if (!width && !height && dimension(w) && dimension(h)) {
      width = dimension(w);
      height = dimension(h);
    }
  };

  const ogType = metaAny(doc, "og:video:type")?.toLowerCase();
  const ogW = metaAny(doc, "og:video:width");
  const ogH = metaAny(doc, "og:video:height");
  const ogUrls = [
    ...new Set(
      ["og:video:secure_url", "og:video:url", "og:video"]
        .map((k) => metaAny(doc, k))
        .filter((u): u is string => !!u),
    ),
  ];
  for (const url of ogUrls) {
    const ref: PageVideoRef = { url, width: dimension(ogW), height: dimension(ogH) };
    if (ogType) ref.type = ogType;
    if (!ogType || !ogType.startsWith("video/")) embeds.push(ref);
    if (!ogType || ogType.startsWith("video/")) files.push(ref);
  }
  if (ogUrls.length) size(ogW, ogH);

  const player = metaAny(doc, "twitter:player");
  if (player) {
    const tw = metaAny(doc, "twitter:player:width");
    const th = metaAny(doc, "twitter:player:height");
    embeds.push({ url: player, width: dimension(tw), height: dimension(th) });
    size(tw, th);
  }

  for (const node of nodes.filter((n) => hasType(n, E.videoTypes))) {
    const w = quantity(node["width"]);
    const h = quantity(node["height"]);
    const embedUrl = asString(node["embedUrl"]);
    const contentUrl = asString(node["contentUrl"]);
    if (embedUrl) embeds.push({ url: embedUrl, width: w, height: h });
    if (contentUrl) {
      const ref: PageVideoRef = { url: contentUrl, width: w, height: h };
      const format = asString(node["encodingFormat"]);
      if (format) ref.type = format;
      files.push(ref);
    }
    size(w, h);
    durationSec ||= parseDuration(node["duration"]);
    thumbnail ??= firstImage(node["thumbnailUrl"] ?? node["thumbnail"]);
  }
  durationSec ||= parseDuration(metaAny(doc, "video:duration") ?? metaAny(doc, "og:video:duration"));

  if (embeds.length === 0 && files.length === 0) return undefined;
  const video: PageVideo = { embeds, files, width, height, durationSec };
  if (thumbnail) video.thumbnail = thumbnail;
  return video;
}

/** A `<meta>` value by `property` or `name` (Twitter tags use either). */
function metaAny(doc: Document, key: string): string | undefined {
  return ogContent(doc, key) ?? metaName(doc, key);
}

/** A positive pixel size from a number or numeric string, else 0. */
function dimension(v: unknown): number {
  const n = typeof v === "string" ? Number(v.trim()) : v;
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

/** JSON-LD sizes come as numbers, strings ("1280", "1280 px") or QuantitativeValue objects. */
function quantity(v: unknown): number {
  if (v && typeof v === "object" && !Array.isArray(v)) return quantity((v as LdNode)["value"]);
  if (typeof v === "string") return dimension(v.replace(/\s*px$/i, ""));
  return dimension(v);
}

/** The nodes a page's JSON-LD blocks consist of — not what is nested in them, except the main entity of a page. */
function outermost(blocks: readonly unknown[]): LdNode[] {
  const isNode = (v: unknown): v is LdNode => !!v && typeof v === "object" && !Array.isArray(v);
  return blocks
    .flat()
    .flatMap((b) => (isNode(b) && Array.isArray(b["@graph"]) ? b["@graph"] : [b]))
    .filter(isNode)
    .flatMap((n) => [n, ...[n["mainEntity"]].flat().filter(isNode)]);
}

/** Parse every ld+json block, deep-collect all object nodes, index by @id. */
function collectLdNodes(doc: Document): { nodes: LdNode[]; index: Map<string, LdNode>; blocks: unknown[] } {
  const blocks: unknown[] = [];
  for (const block of doc.querySelectorAll<HTMLScriptElement>(
    'script[type="application/ld+json"]',
  )) {
    try {
      blocks.push(JSON.parse(block.textContent ?? ""));
    } catch {
      continue;
    }
  }
  return { ...poolNodes(blocks), blocks };
}

/** Deep-collect every object node of parsed JSON-LD data, indexed by @id. */
function poolNodes(data: unknown): { nodes: LdNode[]; index: Map<string, LdNode> } {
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
  visit(data);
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

/** Text without inline markup and entities. */
function plainText(v: string | undefined): string | undefined {
  return v && (decodeEntities(v.replace(/<\/?[a-z][^<>]*>/gi, "")).trim() || undefined);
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

type MetaValues = Record<"property" | "name", Map<string, string>>;
const metaValues = new WeakMap<Document, MetaValues>();

/** A page's `<meta>` values, the first of each: collected once, as some thirty are asked for, and most aren't there. */
function metasOf(doc: Document): MetaValues {
  const known = metaValues.get(doc);
  if (known) return known;
  const found: MetaValues = { property: new Map(), name: new Map() };
  for (const el of metaAll(doc, "meta")) {
    for (const by of ["property", "name"] as const) {
      const key = el.getAttribute(by);
      if (key !== null && !found[by].has(key)) found[by].set(key, el.content.trim());
    }
  }
  metaValues.set(doc, found);
  return found;
}

function ogContent(doc: Document, property: string): string | undefined {
  return metasOf(doc).property.get(property) || undefined;
}

function metaName(doc: Document, name: string): string | undefined {
  return metasOf(doc).name.get(name) || undefined;
}

function metaAll(doc: Document, selector: string): HTMLMetaElement[] {
  return Array.from(doc.querySelectorAll<HTMLMetaElement>(selector));
}

/** Content kind from `og:type` (`article`, as some write it `news.article`, or any `video.*`). */
function ogKind(doc: Document): ContentKind | null {
  const type = ogContent(doc, "og:type")?.toLowerCase();
  if (type === "article" || type === "news.article") return "article";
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
