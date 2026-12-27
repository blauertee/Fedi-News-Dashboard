import type { MastodonStatus } from "../domain/models.js";
import { getConfig } from "../config/Config.js";
import { hostMatches, httpUrl, isPublicHost } from "../util/url.js";

/**
 * What a post says about the article it links to when Mastodon has **no preview
 * card** for it. Mastodon never makes one for posts with a media attachment, and
 * about a third of the outlets post that way (picture + headline + link) — so
 * the link, a provisional headline and a teaser have to come from the post's own
 * HTML.
 *
 * Works on the raw string with a small tokenizer instead of `DOMParser`: the
 * same code then runs in every target (and in the node tests), nothing in the
 * post is ever turned into elements, and the result is plain text and an
 * http(s) URL. Pure apart from reading `pipeline.statusLinks`.
 */

/** One `<a href>` of a post body. */
interface Anchor {
  href: string;
  classes: string[];
  rel: string[];
}

/** An `<a …>` start tag; quoted attribute values may contain `>`. */
const ANCHOR_RE = /<a\b((?:"[^"]*"|'[^']*'|[^'">])*)>/gi;
const ATTR_RE = /([^\s=/>"']+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+))/g;

/**
 * The article a post without a card points to: its first link that leads out of
 * the Fediverse to a page that can be an article. Left out are mentions and
 * hashtags, anything on the author's own server or that looks like a profile or
 * a post (quotes, "RE: …"), site front pages, app stores and social networks,
 * and an outlet's own appeals (donations, subscriptions, shop) — and addresses
 * that aren't on the public internet: the page is fetched next, and a post must
 * not make the browser call a device in the home network. (A card's address has
 * been fetched by the user's server, which refuses those itself.) Null when none
 * remains.
 */
export function articleLink(status: MastodonStatus): string | null {
  const cfg = getConfig().pipeline.statusLinks;
  // Exactly these hosts: an outlet's server may sit under its website's domain
  // (posts on derstandard.at, articles on www.derstandard.at).
  const ownHosts = [status.account.url, status.url, status.uri].flatMap((u) => hostOf(u ?? "") ?? []);
  const fediversePaths = cfg.fediversePathPatterns.map((p) => new RegExp(p, "i"));
  const ignoredPath = new RegExp(cfg.ignoredPathPattern, "i");
  for (const { href, classes, rel } of anchors(status.content)) {
    if (classes.includes("mention") || classes.includes("hashtag") || rel.includes("tag")) continue;
    const safe = href.length <= cfg.maxUrlLength ? httpUrl(href) : null;
    if (!safe) continue;
    const url = new URL(safe);
    if (url.username || url.password) continue; // "https://tagesschau.de@evil.example/"
    if (!isPublicUrl(safe)) continue;
    if (ownHosts.includes(url.hostname) || hostMatches(safe, cfg.ignoredHosts)) continue;
    if (url.pathname === "/" && !url.search) continue;
    if (fediversePaths.some((re) => re.test(url.pathname)) || ignoredPath.test(url.pathname)) continue;
    return safe;
  }
  return null;
}

/** Whether an address is that of a profile or a post on some server of the Fediverse. */
export function isFediversePath(url: string): boolean {
  try {
    const { pathname } = new URL(url);
    return getConfig().pipeline.statusLinks.fediversePathPatterns.some((p) => new RegExp(p, "i").test(pathname));
  } catch {
    return false;
  }
}

/** Whether an address is on the public internet, by its host name (see `isPublicHost`). */
export function isPublicUrl(url: string): boolean {
  const host = hostOf(url);
  return host !== null && isPublicHost(host, getConfig().discovery.privateHostSuffixes);
}

/** Whether the post links anywhere but to people and hashtags (a card may still come). */
export function hasPlainLink(status: MastodonStatus): boolean {
  return plainLink(status) !== null;
}

/** The first address a post links to that is no person and no hashtag — article or not. */
export function plainLink(status: MastodonStatus): string | null {
  const found = anchors(status.content).find(
    ({ href, classes, rel }) =>
      httpUrl(href) !== null && !classes.includes("mention") && !classes.includes("hashtag") && !rel.includes("tag"),
  );
  return found ? httpUrl(found.href) : null;
}

/** Whether a post links to one of the outlet's own appeals: donations, subscriptions, shop. */
export function isAppeal(status: MastodonStatus): boolean {
  const ignoredPath = new RegExp(getConfig().pipeline.statusLinks.ignoredPathPattern, "i");
  return anchors(status.content).some(({ href }) => {
    const safe = httpUrl(href);
    return safe !== null && ignoredPath.test(new URL(safe).pathname);
  });
}

/**
 * Whether a post is nothing but a plea of whoever wrote it for themselves — subscribe, donate, join, support us —: no article behind
 * it, and one of `pleaPatterns` in its words. (One that links to such a page `isAppeal` knows by the address.)
 */
export function isPlea(status: MastodonStatus): boolean {
  if (status.card || articleLink(status) !== null) return false;
  const text = textLines(status.content).join(" ");
  return getConfig().pipeline.statusLinks.pleaPatterns.some((p) => new RegExp(p, "iu").test(text));
}

/** The provisional headline and teaser a post's text gives. */
export interface StatusText {
  /** `""` when no line of the post reads like a headline. */
  title: string;
  /** The rest of the text; `""` when the headline is all there is. */
  teaser: string;
}

/**
 * Split a post into headline and teaser. Outlets write one of a few shapes:
 * headline, teaser and link on separate lines; a place name, then the headline
 * ("Ladenburg / Was tut die Stadt fürs Klima?" becomes "Ladenburg: Was …"); or
 * plain sentences. So: the first line that reads like a headline — long enough,
 * short enough, not ending like a sentence — else the first full sentence, if
 * that fits a headline's length. Link addresses, trailing hashtags and the
 * outlets' subscription marks ("(HZ+)", "€") are no part of either.
 */
export function statusText(content: string): StatusText {
  const cfg = getConfig().pipeline.statusLinks;
  const marks = new RegExp(cfg.leadingMarksPattern, "i");
  const lines = textLines(content)
    .map((l) => l.replace(marks, "").trim())
    .filter((l) => /\p{L}/u.test(l));
  const fits = (s: string): boolean =>
    s.length >= cfg.titleMinChars && s.length <= cfg.titleMaxChars && wordCount(s) >= cfg.titleMinWords;

  let at = lines.findIndex((l) => fits(l) && !/[.:…]$/.test(l));
  if (at >= 0) {
    let title = lines[at]!;
    const rest = lines.filter((_, i) => i !== at);
    const kicker = at > 0 ? lines[at - 1]! : "";
    if (kicker && wordCount(kicker) < cfg.titleMinWords && /[\p{L}\p{N}]$/u.test(kicker)) {
      const joined = `${kicker}: ${title}`;
      if (joined.length <= cfg.titleMaxChars) {
        title = joined;
        rest.splice(at - 1, 1);
      }
    }
    return { title, teaser: rest.join(" ") };
  }
  at = lines.findIndex((l) => fits(firstSentence(l)));
  if (at < 0) return { title: "", teaser: lines.join(" ") };
  const title = firstSentence(lines[at]!);
  const rest = lines.map((l, i) => (i === at ? l.slice(title.length).trim() : l)).filter(Boolean);
  return { title: title.replace(/\.$/, ""), teaser: rest.join(" ") };
}

/**
 * A post's text as a teaser for the story it shares: without link addresses, trailing
 * hashtags and the people it is addressed to. "" for a reply, which talks to somebody
 * and not about the story.
 */
export function statusTeaser(status: Pick<MastodonStatus, "content" | "isReply">): string {
  if (status.isReply) return "";
  return textLines(status.content, /^\s*(?:@[\p{L}\p{N}_.@-]+[\s,:]*)+/u).join(" ");
}

/**
 * Whether a URL looks like one article rather than a landing page — a longer
 * number or a slug of several words in its path. Asked only when the page itself
 * couldn't be read.
 */
export function looksLikeArticleUrl(url: string): boolean {
  try {
    return new RegExp(getConfig().pipeline.statusLinks.articlePathPattern, "i").test(new URL(url).pathname);
  } catch {
    return false;
  }
}

/** Every anchor of a post body, in order. */
function anchors(content: string): Anchor[] {
  const out: Anchor[] = [];
  for (const m of bounded(content).matchAll(ANCHOR_RE)) {
    const attrs = new Map<string, string>();
    for (const a of (m[1] ?? "").matchAll(ATTR_RE)) {
      const name = a[1]!.toLowerCase();
      if (!attrs.has(name)) attrs.set(name, decodeEntities(a[2] ?? a[3] ?? a[4] ?? ""));
    }
    out.push({
      href: (attrs.get("href") ?? "").trim(),
      classes: tokens(attrs.get("class")),
      rel: tokens(attrs.get("rel")),
    });
  }
  return out;
}

/** The text of a post by line: block ends and `<br>` break lines, quoted posts and link addresses go, and what `without` matches. */
function textLines(content: string, without: RegExp | string = ""): string[] {
  return bounded(content)
    .replace(/<p\b[^>]*\bclass\s*=\s*["'][^"']*\bquote-inline\b[^>]*>[\s\S]*?<\/p\s*>/gi, "\n")
    .replace(/<br\b[^>]*>|<\/(?:p|div|li|h[1-6]|blockquote)\s*>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .split("\n")
    .map((line) =>
      decodeEntities(line)
        .replace(without, "")
        .replace(/https?:\/\/\S+/gi, " ")
        .replace(/\s+/g, " ")
        // Trailing hashtags are labels; one inside a sentence is a word of it.
        .replace(/(?:\s*#[\p{L}\p{N}_]+)+\s*$/u, "")
        .replace(/#(?=[\p{L}\p{N}_])/gu, "")
        // Emoji and arrows pointing at the link that was just removed.
        .replace(/^[^\p{L}\p{N}"'„“”»«‘’(€+]+|[\s\p{Extended_Pictographic}\u{fe0f}\u{1f3fb}-\u{1f3ff}➡→▶|–-]+$/gu, "")
        .trim(),
    )
    .filter(Boolean);
}

/** Post bodies are at most a few thousand characters; a longer one isn't scanned to its end. */
function bounded(content: string): string {
  return content
    .slice(0, getConfig().pipeline.statusLinks.maxContentLength)
    .replace(/<!--[\s\S]*?(?:-->|$)/g, "")
    .replace(/<(script|style)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, "");
}

function firstSentence(line: string): string {
  // Not after a number ("24. Dezember") or a one-letter abbreviation ("z. B.").
  return /^.*?(?<!\b\p{L}|\d)[.!?](?=\s|$)/u.exec(line)?.[0] ?? line;
}

function wordCount(s: string): number {
  return s.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
}

function tokens(v: string | undefined): string[] {
  return (v ?? "").toLowerCase().split(/\s+/).filter(Boolean);
}

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

/** Decode the entities Mastodon's sanitizer emits, plus numeric ones. The result is text, never markup. */
export function decodeEntities(s: string): string {
  return s.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|([a-z]+));/gi, (whole, hex, dec, name) => {
    if (name) return NAMED_ENTITIES[String(name).toLowerCase()] ?? whole;
    const code = parseInt(hex ?? dec, hex ? 16 : 10);
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : "";
  });
}
