import { getConfig } from "../config/Config.js";
import { hasPaywallMark, parsePage, type PageMetadata } from "../pipeline/stages/MetadataEnricher.js";
import { hostMatches, registrableDomain } from "../util/url.js";
import { absolute, sanitize, textOf, type SafeElement, type SafeNode, type SourceNode } from "./sanitize.js";

/** An article as the reading view shows it. Everything in it is plain data (`sanitize.ts`). */
export interface ReadableArticle {
  /** Where the page is in the end, after redirects. */
  url: string;
  title: string;
  byline: string;
  /** The language the page declares ("" if none), so that words are hyphenated and read out right. */
  lang: string;
  isRightToLeft: boolean;
  lead: LeadPicture | null;
  content: SafeNode[];
}

export interface LeadPicture {
  image: SafeElement;
  caption: SafeNode[];
}

/**
 * Why there is no article to show. `media`: a page to watch or listen to. `noText`: a gallery, a
 * front page, a page that writes itself with scripts. `tooLarge`: more than is worked through.
 */
export type NotReadable = "paywalled" | "media" | "noText" | "tooLarge";

/** Mozilla's Readability, as far as it is used (public/vendor/readability). */
export type ReadabilityClass = new (
  doc: Document,
  options: { charThreshold: number; maxElemsToParse: number; serializer: (el: Element) => unknown },
) => {
  parse(): { title?: string | null; byline?: string | null; lang?: string | null; dir?: string | null; content: unknown } | null;
};

/**
 * The article in a page's HTML. The page becomes a document that belongs to no window
 * (`DOMParser`): nothing in it runs and nothing is loaded. Readability — what Firefox's own
 * reader view uses — finds the article in it and hands over the element itself, never HTML; what
 * of that may be shown is `sanitize`'s decision.
 */
export function extractArticle(html: string, url: string, Readability: ReadabilityClass): ReadableArticle | NotReadable {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const page = parsePage(doc);
  if (isForSubscribers(page, html, url)) return "paywalled";
  // Read now: Readability takes the document apart.
  const isMedia = declaresMedia(doc, page);
  const site = doc.querySelector('meta[property="og:site_name"]')?.getAttribute("content") ?? "";
  const preview = absolute(doc.querySelector('meta[property="og:image"], meta[name="twitter:image"]')?.getAttribute("content"), url);
  // Its addresses are relative to where the page is, unless it says otherwise.
  const base = absolute(doc.querySelector("base[href]")?.getAttribute("href"), url) ?? url;
  settle(doc, base);
  const { minTextChars, minParagraphChars, maxElements } = getConfig().reader.extract;
  if (doc.getElementsByTagName("*").length > maxElements) return "tooLarge";
  const found = new Readability(doc, { charThreshold: minTextChars, maxElemsToParse: maxElements, serializer: (el) => el }).parse();
  const content = found ? sanitize(found.content as SourceNode, base) : [];
  if (runningText(content, minParagraphChars) < minTextChars) return isMedia ? "media" : "noText";

  const { lead, rest } = takeLead(content, preview ? { tag: "img", children: [], src: preview } : null);
  const title = tidy(found!.title);
  const { byline, text } = takeByline(withoutFrame(rest, title), tidy(found!.byline));
  return {
    url,
    title,
    byline: isOutlet(byline, site, url) ? "" : byline,
    lang: /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i.test(found!.lang ?? "") ? found!.lang! : "",
    isRightToLeft: found!.dir === "rtl",
    lead,
    content: text,
  };
}

/**
 * A parsed document takes the address of the page that parsed it — the app's own, and
 * Readability would make every relative link and picture lead there. Tell it where it is from:
 * by the property it asks, as the app's policy lets no `<base>` count, in a parsed document neither.
 */
function settle(doc: Document, base: string): void {
  Object.defineProperty(doc, "baseURI", { value: base });
}

/** By the same signs as in the news themselves (`StoryFlagger`): the page's own mark, else what it declares — except where that is known to be wrong. */
function isForSubscribers(page: PageMetadata, html: string, url: string): boolean {
  if (hasPaywallMark(html, url)) return true;
  if (hostMatches(url, getConfig().pipeline.storyFlagger.paywallClaimIgnoredHosts)) return false;
  return page.freeToRead === false;
}

function declaresMedia(doc: Document, page: PageMetadata): boolean {
  const { mediaTypes } = getConfig().reader.article;
  if (/^(?:video|music)\b/i.test(doc.querySelector('meta[property="og:type"]')?.getAttribute("content") ?? "")) return true;
  return page.ldTypes.some((t) => mediaTypes.includes(t));
}

/** Characters in paragraphs, list items and quotes long enough to be sentences. */
function runningText(nodes: readonly SafeNode[], minParagraph: number): number {
  let total = 0;
  for (const node of nodes) {
    if (typeof node === "string") continue;
    if (node.tag === "p" || node.tag === "li") {
      const { length } = textOf([node]).replace(/\s+/g, " ").trim();
      if (length >= minParagraph) total += length;
    } else total += runningText(node.children, minParagraph);
  }
  return total;
}

/**
 * The picture above the text: the article's own, if it stands at its beginning, with its
 * caption; else the one the page names for link previews. Either way not a second time further
 * down.
 */
function takeLead(content: readonly SafeNode[], picture: SafeElement | null): { lead: LeadPicture | null; rest: SafeNode[] } {
  let before = 0;
  for (const [i, node] of content.entries()) {
    if (before > getConfig().reader.article.leadPictureWithinChars) break;
    const image = typeof node !== "string" && node.tag === "figure" ? pictureIn(node) : null;
    if (image) {
      const caption = (node as SafeElement).children.find((c): c is SafeElement => typeof c !== "string" && c.tag === "figcaption");
      return { lead: { image, caption: caption?.children ?? [] }, rest: withoutPicture([...content.slice(0, i), ...content.slice(i + 1)], image.src!) };
    }
    before += textOf([node]).length;
  }
  return { lead: picture && { image: picture, caption: [] }, rest: picture ? withoutPicture(content, picture.src!) : [...content] };
}

/** Without what a page's own frame leaves at the ends: the headline once more above, a heading below with nothing under it ("0 comments"). */
function withoutFrame(content: readonly SafeNode[], title: string): SafeNode[] {
  const isHeading = (node: SafeNode | undefined): boolean => typeof node === "object" && /^h\d$/.test(node.tag);
  const { bylineWithinBlocks, bylineMaxChars } = getConfig().reader.extract;
  const said = title.toLowerCase();
  const out = content.filter((node, i) => {
    const line = tidy(textOf([node])).toLowerCase();
    return !(i < bylineWithinBlocks && isHeading(node) && said !== "" && line.includes(said) && line.length <= said.length + bylineMaxChars);
  });
  while (isHeading(out.at(-1))) out.pop();
  return out;
}

/** "DER SPIEGEL" as the author of an article in it says nothing. */
function isOutlet(byline: string, site: string, url: string): boolean {
  const plain = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  const name = plain(byline);
  const host = registrableDomain(new URL(url).hostname).split(".")[0]!;
  // "spiegel.de" is "Der Spiegel": an article and nothing else before it.
  return name !== "" && (name === plain(site) || new RegExp(`^(?:der|die|das|the|le|la|il|el)?${plain(host)}$`).test(name));
}

/**
 * Who wrote it, once: a page that names its author in its data mostly does so above the text,
 * too, and says more there ("Von Jule Martens, Helgoland · Stand: 15.53 Uhr"). That line is it, then.
 */
function takeByline(content: SafeNode[], byline: string): { byline: string; text: SafeNode[] } {
  if (byline === "") return { byline, text: content };
  const { bylineWithinBlocks, bylineMaxChars } = getConfig().reader.extract;
  for (const [i, node] of content.slice(0, bylineWithinBlocks).entries()) {
    const line = tidy(textOf([node]));
    if (!line.includes(byline)) continue;
    if (line.length > bylineMaxChars) return { byline: "", text: content }; // said in the text itself
    return { byline: line, text: content.filter((_, k) => k !== i) };
  }
  return { byline: byline.slice(0, bylineMaxChars), text: content };
}

function pictureIn(node: SafeElement): SafeElement | null {
  for (const child of node.children) {
    if (typeof child === "string") continue;
    const found = child.tag === "img" ? child : pictureIn(child);
    if (found) return found;
  }
  return null;
}

/** Without the figures that show `src` again — in another size it often has the same file name. */
function withoutPicture(content: readonly SafeNode[], src: string): SafeNode[] {
  const file = fileOf(src);
  return content.filter((node) => {
    const image = typeof node !== "string" && node.tag === "figure" ? pictureIn(node) : null;
    return !image || (image.src !== src && (file === "" || fileOf(image.src!) !== file));
  });
}

/** "storm-4711.jpg"; "" for names that say nothing ("image.jpg", "16x9"). */
function fileOf(src: string): string {
  const name = src.startsWith("data:") ? "" : (new URL(src).pathname.split("/").pop() ?? "");
  return name.replace(/\.\w+$/, "").length >= 10 ? name : "";
}

const tidy = (text: string | null | undefined): string => (text ?? "").replace(/\s+/g, " ").trim();
