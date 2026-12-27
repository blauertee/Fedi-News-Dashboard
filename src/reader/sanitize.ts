import { getConfig } from "../config/Config.js";
import { httpUrl } from "../util/url.js";

/**
 * What of a stranger's markup may stand in the app: text and its structure, links, pictures.
 *
 * Nothing is cleaned and passed on. The page's tree is walked, and what is allowed is written
 * down as **plain data** (`SafeNode`): a tag from the list below, the few values it may carry,
 * its content. `ui/articleDom.ts` builds new elements from that. No piece of the page's
 * markup is ever parsed again (no `innerHTML`), none of its nodes or attributes moves over, so an
 * event handler, a style or a trick with the parser has no way in: what isn't known here
 * doesn't exist. Pure; the tree only has to look like a DOM (`SourceNode`), so node tests can
 * bring their own.
 */

/** The little of a DOM node that is looked at. */
export interface SourceNode {
  readonly nodeType: number;
  readonly nodeName: string;
  readonly textContent: string | null;
  readonly childNodes: ArrayLike<SourceNode>;
  getAttribute?(name: string): string | null;
}

export interface SafeElement {
  tag: SafeTag;
  children: SafeNode[];
  /** Of an `a`: an absolute http(s) address. */
  href?: string;
  /** Of an `img`: http(s), or a picture written into the page (`data:`, raster formats only). */
  src?: string;
  alt?: string;
  width?: number;
  height?: number;
  /** Of a table's cells. */
  colspan?: number;
  rowspan?: number;
  /** Of an `ol`. */
  start?: number;
}
export type SafeNode = string | SafeElement;

const BLOCKS = [
  "p", "h2", "h3", "h4", "ul", "ol", "li", "dl", "dt", "dd", "blockquote", "pre", "hr",
  "figure", "figcaption", "table", "caption", "thead", "tbody", "tfoot", "tr", "th", "td",
] as const;
const INLINE = ["a", "em", "strong", "code", "sub", "sup", "q", "cite", "s", "small", "mark", "abbr", "br", "img"] as const;
export type SafeTag = (typeof BLOCKS)[number] | (typeof INLINE)[number];
const BLOCK_TAGS: ReadonlySet<string> = new Set(BLOCKS);
const ALLOWED: ReadonlySet<string> = new Set([...BLOCKS, ...INLINE]);
/** The same thing under another name. The page's headline is the view's own, so headings start one lower. */
const SAME_AS: Readonly<Record<string, SafeTag>> = { h1: "h2", h5: "h4", h6: "h4", b: "strong", i: "em", dfn: "em", strike: "s", del: "s", kbd: "code", samp: "code", tt: "code" };
/** Gone with everything in them: code, frames, things to operate, drawings, sound and film. */
const DROPPED: ReadonlySet<string> = new Set([
  "script", "style", "noscript", "template", "iframe", "frame", "frameset", "noframes", "object", "embed", "applet", "param",
  "input", "button", "select", "option", "optgroup", "datalist", "textarea", "output", "progress", "meter", "dialog",
  "svg", "math", "canvas", "map", "area", "video", "audio", "source", "track", "head", "title", "meta", "link", "base", "portal", "fencedframe",
]);
/** Boxes without a meaning of their own; what stands loose in one is a paragraph. Everything else unknown is just let go of, its content stays. */
const BOXES: ReadonlySet<string> = new Set(["div", "section", "article", "main", "header", "footer", "aside", "nav", "center", "address", "details", "summary", "fieldset", "form", "hgroup", "body", "html"]);
/** Holds only its own kind: loose text in between is layout. */
const STRUCTURE: ReadonlySet<string> = new Set(["ul", "ol", "dl", "table", "thead", "tbody", "tfoot", "tr"]);
/** Meaningless without content. */
const NEVER_EMPTY: ReadonlySet<string> = new Set(["p", "h2", "h3", "h4", "ul", "ol", "li", "dl", "dt", "dd", "blockquote", "pre", "figure", "figcaption", "caption", "a", "em", "strong", "code", "sub", "sup", "q", "cite", "s", "small", "mark", "abbr", "thead", "tbody", "tfoot", "tr", "table"]);
const ELEMENT = 1;
const TEXT = 3;
/** Raster formats only: an SVG can hold a script. */
const DATA_IMAGE = /^data:image\/(?:png|jpe?g|gif|webp|avif);base64,[a-z0-9+/=\s]+$/i;

/** The allowed part of `root`'s content; addresses in it are relative to `base`. */
export function sanitize(root: SourceNode, base: string): SafeNode[] {
  return paragraphs(contentOf(root, base, 0));
}

function contentOf(node: SourceNode, base: string, depth: number): SafeNode[] {
  const out: SafeNode[] = [];
  for (const child of Array.from(node.childNodes)) {
    if (child.nodeType === TEXT) out.push(child.textContent ?? "");
    else if (child.nodeType === ELEMENT) out.push(...elementOf(child, base, depth + 1));
    // Comments, processing instructions: nothing.
  }
  return out;
}

function elementOf(node: SourceNode, base: string, depth: number): SafeNode[] {
  const name = node.nodeName.toLowerCase();
  if (DROPPED.has(name)) return [];
  // Hidden for readers, too: often an advert's or a form's, or a second copy for machines.
  if (node.getAttribute?.("hidden") != null || node.getAttribute?.("aria-hidden") === "true") return [];
  if (depth > getConfig().reader.sanitize.maxDepth) return visibleText(node);
  const tag = SAME_AS[name] ?? (ALLOWED.has(name) ? (name as SafeTag) : null);
  if (tag === "img") return picture(node, base);
  if (tag === "br" || tag === "hr") return [{ tag, children: [] }];

  const children = contentOf(node, base, depth);
  const hasBlocks = children.some(isBlock);
  if (tag === null) return BOXES.has(name) ? paragraphs(children) : children;
  if (NEVER_EMPTY.has(tag) && isEmpty(children)) return [];
  // Around blocks, or a picture alone, a paragraph isn't one, and an inline element says nothing about the text.
  if (tag === "p") return hasBlocks || isPictureOnly(children) ? paragraphs(children) : [{ tag, children }];
  if (tag === "a") {
    if (hasBlocks && isTeaser(children, linkTarget(node, base))) return [];
    const href = hasBlocks || isPictureOnly(children) ? null : linkTarget(node, base);
    return href ? [{ tag, children, href }] : children;
  }
  if (!BLOCK_TAGS.has(tag)) return hasBlocks ? children : [{ tag, children }];
  return [{ tag, children: inBlock(tag, children, hasBlocks), ...cellSpans(node, tag) }];
}

/** A picture's own address: what one opens to see it larger. */
const PICTURE_FILE = /\.(?:jpe?g|png|gif|webp|avif)$/i;

/**
 * A link around a whole box — a headline and a text, a price and a button — leads to something else and advertises it:
 * another article, a subscription. A link in a text is around words, and one around a picture may hold its caption.
 * Held against markup gone wrong: a link nobody closed has much more in it than a box.
 */
function isTeaser(children: SafeNode[], href: string | null): boolean {
  if (!href || PICTURE_FILE.test(new URL(href).pathname)) return false;
  const texts = paragraphs(children).map((block) => (isTag(block, "figure") ? "" : textOf([block]).trim())).filter(Boolean);
  return texts.length > 1 && texts.join(" ").length <= getConfig().reader.sanitize.maxTeaserChars;
}

/** The content of a block, as this kind of block may have it. */
function inBlock(tag: SafeTag, children: SafeNode[], hasBlocks: boolean): SafeNode[] {
  if (STRUCTURE.has(tag)) return children.filter((c) => typeof c !== "string");
  // Boxes around a picture have become figures of their own.
  if (tag === "figure") return children.flatMap((c) => (isTag(c, "figure") ? (c as SafeElement).children : [c])).filter((c) => typeof c !== "string" || c.trim() !== "");
  // A list item, a quote or a cell holds paragraphs or plain text, not both side by side.
  return hasBlocks && tag !== "pre" ? paragraphs(children) : children;
}

/** Where a link leads: another http(s) page. Not into this one (`#…`), nowhere else (`javascript:`, `mailto:`, `data:`, …). */
function linkTarget(node: SourceNode, base: string): string | null {
  const href = absolute(node.getAttribute?.("href"), base);
  const page = absolute(base, base);
  return href && page && href.split("#")[0] === page.split("#")[0] ? null : href;
}

function picture(node: SourceNode, base: string): SafeNode[] {
  const { minPicturePx, minDataImageChars, maxDataImageChars } = getConfig().reader.sanitize;
  const width = size(node, "width");
  const height = size(node, "height");
  if ((width !== null && width < minPicturePx) || (height !== null && height < minPicturePx)) return [];
  const raw = (node.getAttribute?.("src") ?? "").trim();
  const isData = raw.length >= minDataImageChars && raw.length <= maxDataImageChars && DATA_IMAGE.test(raw);
  const src = fromSrcset(node.getAttribute?.("srcset") ?? "", base) ?? absolute(raw, base) ?? (isData ? raw : null);
  if (!src) return [];
  const alt = (node.getAttribute?.("alt") ?? "").trim();
  return [{ tag: "img", children: [], src, ...(alt ? { alt } : {}), ...(width && height ? { width, height } : {}) }];
}

/** The smallest of a picture's sizes that is wide enough, else the widest. */
function fromSrcset(srcset: string, base: string): string | null {
  const wanted = getConfig().reader.sanitize.pictureWidthPx;
  const sizes: { url: string; width: number }[] = [];
  let address = "";
  // "a.jpg 400w, b.jpg 800w" — word by word: a page may well come with a megabyte of it.
  for (const word of srcset.split(/\s+/)) {
    const [, width, next] = /^(\d{1,5})w(?:,(.*))?$/.exec(word) ?? [];
    const url = width === undefined ? null : absolute(address, base);
    if (url) sizes.push({ url, width: Number(width) });
    address = width === undefined ? word : (next ?? "");
  }
  sizes.sort((a, b) => a.width - b.width);
  return (sizes.find((s) => s.width >= wanted) ?? sizes.at(-1))?.url ?? null;
}

/** The http(s) address `raw` stands for on the page `base`; null for anything else. */
export function absolute(raw: string | null | undefined, base: string): string | null {
  if (!raw?.trim()) return null;
  try {
    return httpUrl(new URL(raw.trim(), base).href);
  } catch {
    return null;
  }
}

/** A whole number from an attribute, if it is a sensible one. */
function whole(node: SourceNode, name: string, max: number): number | null {
  const raw = node.getAttribute?.(name)?.trim() ?? "";
  const n = /^\d{1,5}$/.test(raw) ? Number(raw) : 0;
  return n >= 1 && n <= max ? n : null;
}

const size = (node: SourceNode, name: string): number | null => whole(node, name, 20_000);

function cellSpans(node: SourceNode, tag: SafeTag): Partial<SafeElement> {
  if (tag === "ol") {
    const start = whole(node, "start", 9999);
    return start && start > 1 ? { start } : {};
  }
  if (tag !== "td" && tag !== "th") return {};
  const [colspan, rowspan] = [whole(node, "colspan", 50), whole(node, "rowspan", 200)];
  return { ...(colspan && colspan > 1 ? { colspan } : {}), ...(rowspan && rowspan > 1 ? { rowspan } : {}) };
}

/** What stands loose among blocks, gathered into paragraphs; a picture without words becomes a figure. */
function paragraphs(nodes: readonly SafeNode[]): SafeNode[] {
  const out: SafeNode[] = [];
  let loose: SafeNode[] = [];
  const flush = (): void => {
    // Two line breaks were a paragraph before there were any.
    for (const run of splitAtBreaks(loose)) if (!isEmpty(run)) out.push(isPictureOnly(run) ? { tag: "figure", children: run.filter((n) => typeof n !== "string") } : { tag: "p", children: run });
    loose = [];
  };
  for (const node of nodes) {
    if (!isBlock(node)) loose.push(node);
    else {
      flush();
      out.push(node);
    }
  }
  flush();
  return out;
}

function splitAtBreaks(nodes: readonly SafeNode[]): SafeNode[][] {
  const runs: SafeNode[][] = [[]];
  let breaks = 0;
  for (const node of nodes) {
    if (isTag(node, "br")) {
      breaks++;
      continue;
    }
    if (typeof node === "string" && node.trim() === "" && breaks > 0) continue;
    if (breaks > 1) runs.push([]);
    else if (breaks === 1 && !isEmpty(runs.at(-1)!)) runs.at(-1)!.push({ tag: "br", children: [] });
    breaks = 0;
    runs.at(-1)!.push(node);
  }
  return runs;
}

const isTag = (node: SafeNode, tag: SafeTag): boolean => typeof node !== "string" && node.tag === tag;
const isBlock = (node: SafeNode): boolean => typeof node !== "string" && BLOCK_TAGS.has(node.tag);
const isPictureOnly = (nodes: readonly SafeNode[]): boolean => textOf(nodes).trim() === "";

/** Neither text nor a picture in it. */
function isEmpty(nodes: readonly SafeNode[]): boolean {
  return nodes.every((n) => (typeof n === "string" ? n.trim() === "" : n.tag !== "img" && n.tag !== "hr" && isEmpty(n.children)));
}

/** All the text of a node, without what is dropped: for what is nested too deep. */
function visibleText(node: SourceNode): SafeNode[] {
  const parts: string[] = [];
  const open: SourceNode[] = [node];
  while (open.length > 0) {
    const next = open.pop()!;
    if (next.nodeType === TEXT) parts.push(next.textContent ?? "");
    else if (next.nodeType === ELEMENT && !DROPPED.has(next.nodeName.toLowerCase())) open.push(...Array.from(next.childNodes).reverse());
  }
  const text = parts.join("");
  return text.trim() ? [text] : [];
}

/** The plain text of sanitised content. */
export function textOf(nodes: readonly SafeNode[]): string {
  return nodes.map((n) => (typeof n === "string" ? n : textOf(n.children))).join("");
}
