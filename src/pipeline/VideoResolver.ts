import type { MediaAttachment, PreviewCard, VideoInfo, VideoSource } from "../domain/models.js";
import { getConfig, type EmbedRule } from "../config/Config.js";
import { httpUrl } from "../util/url.js";

/**
 * Decides whether — and how — an item's video can play in the page's own
 * player, from what the pipeline already knows: the post's preview card, its
 * media attachments, and the video metadata the enricher read off the page.
 * Pure (no network, no storage, no DOM writes) and unit-tested from node
 * (`scripts/video.test.mjs`).
 *
 * **Security model.** Provider HTML (an oEmbed `<iframe>` snippet from the
 * card) is never inserted anywhere: it is parsed into an inert document, only
 * the iframe's `src` is read, and that URL must match an entry of the embed
 * allowlist (`pipeline.videoResolver.embedRules`) — exact host, path pattern —
 * after which the player URL is **rebuilt from the rule's template**, with only
 * whitelisted query parameters carried over. The player iframe itself is built
 * by `ui/VideoPlayerDialog` with its own `sandbox`/`allow`/`referrerpolicy`.
 * Direct files must be https and look like a progressive video (mp4/webm by
 * extension or declared type); HLS playlists are not played (Firefox has no
 * native HLS) and fall back to the site.
 *
 * **Priority.** A progressive file beats a provider player wherever both are
 * known — it needs no third-party player, no Referer trick, and plays on every
 * target (Android WebView and the `file://` page included). Files: a native
 * video attachment, then the page's `og:video` (video/*) and JSON-LD
 * `contentUrl`. Players: the card's oEmbed iframe (when the card is a `video`
 * card), its `embed_url`, the page's `og:video` (text/html), `twitter:player`
 * and JSON-LD `embedUrl`, and finally the shared URL itself (a YouTube watch
 * link, a `vimeo.com/<id>` page, …) rewritten by the same rules.
 *
 * **Fallbacks.** Files expire. So a file is remembered with what else is known
 * (`VideoInfo.fallbacks`): the same file on the server the post came from, then the
 * first provider's player. They pass the same checks, when resolved and again right
 * before they load (`playableSources`), and nobody is contacted until the one
 * before has failed.
 */

/** Video metadata harvested from the linked page (raw, untrusted strings). */
export interface PageVideo {
  /** Player URLs in priority order: `og:video` (text/html), `twitter:player`, JSON-LD `embedUrl`. */
  embeds: PageVideoRef[];
  /** File URLs in priority order: `og:video` (video/*), JSON-LD `contentUrl`. */
  files: PageVideoRef[];
  /** Size of the video when the page states it (0 = unknown). */
  width: number;
  height: number;
  /** Length in seconds (0 = unknown). */
  durationSec: number;
  /** A still for the video (JSON-LD `thumbnailUrl`), if any. */
  thumbnail?: string;
}

export interface PageVideoRef {
  url: string;
  /** Declared MIME type (`og:video:type`, JSON-LD `encodingFormat`), if any. */
  type?: string;
  width?: number;
  height?: number;
}

/** Everything the resolver looks at for one item. */
export interface VideoSources {
  /** The item's canonical URL (the shared link, or the post for native videos). */
  pageUrl: string;
  card?: PreviewCard | null;
  attachments?: readonly MediaAttachment[];
  page?: PageVideo | null;
  /** Name shown as the provider of a page's own video file (the outlet domain). */
  outlet?: string;
}

/** The slice of a parsed document the resolver reads. */
export type HtmlParser = (html: string) => {
  querySelector(selector: string): { getAttribute(name: string): string | null } | null;
} | null;

/**
 * The browser's `DOMParser`: an inert document — scripts don't run, nothing is
 * fetched. Returns null where there is none (node), so the resolver simply
 * finds no iframe there unless a parser is passed in.
 */
const domParser: HtmlParser = (html) =>
  typeof DOMParser === "undefined" ? null : new DOMParser().parseFromString(html, "text/html");

/** A rule match: the rebuilt player URL and the rule that accepted it. */
export interface EmbedMatch {
  src: string;
  rule: EmbedRule;
}

/** Context a rule may require (see `EmbedRule.requires`). */
export interface EmbedContext {
  /**
   * The host of the shared page when its card names PeerTube as the oEmbed
   * provider, else null. The provider name is the site's own claim, so it only
   * ever vouches for that very host: the player that opens is the site the story
   * names, never a third one.
   */
  peertube: string | null;
}

/** A query value worth carrying over: short and free of anything that could break out. */
const SAFE_PARAM = /^[A-Za-z0-9_.:-]{1,64}$/;

const regexCache = new Map<string, RegExp | null>();
function compiled(source: string): RegExp | null {
  if (!regexCache.has(source)) {
    let re: RegExp | null = null;
    try {
      re = new RegExp(source);
    } catch {
      re = null; // a broken pattern in config matches nothing
    }
    regexCache.set(source, re);
  }
  return regexCache.get(source) ?? null;
}

/**
 * Parse an absolute https URL from untrusted input, or null. Protocol-relative
 * `//host/…` (common in oEmbed snippets) is read as https. URLs with
 * credentials, an explicit port, or over the length cap are refused.
 */
export function safeHttpsUrl(raw: unknown): URL | null {
  if (typeof raw !== "string") return null;
  const text = raw.trim();
  if (!text || text.length > getConfig().pipeline.videoResolver.maxUrlLength) return null;
  let url: URL;
  try {
    url = new URL(text.startsWith("//") ? `https:${text}` : text);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
  return url;
}

/** A real-looking DNS name: letters, digits, dots and dashes, at least one dot, not an IP. */
function plausibleHost(host: string): boolean {
  if (!/^[a-z0-9.-]+$/.test(host) || !host.includes(".")) return false;
  if (host.startsWith(".") || host.endsWith(".") || host.includes("..")) return false;
  return !/^[0-9.]+$/.test(host);
}

/** The allowlist entry with this id, if it still exists. */
export function embedRule(id: string): EmbedRule | null {
  return getConfig().pipeline.videoResolver.embedRules.find((r) => r.id === id) ?? null;
}

/**
 * Match a URL against the embed allowlist and rebuild the player URL from the
 * first rule that accepts it, or null. The rebuilt URL is checked once more:
 * https, and its host the template's own (or, for an any-host rule, the host
 * that matched) — a capture can only ever end up in the path.
 */
export function matchEmbed(raw: unknown, ctx: EmbedContext): EmbedMatch | null {
  const url = safeHttpsUrl(raw);
  if (!url) return null;
  const host = url.hostname.toLowerCase();
  const path = url.pathname + url.search;
  for (const rule of getConfig().pipeline.videoResolver.embedRules) {
    const anyHost = rule.hosts.includes("*");
    if (anyHost) {
      if (!rule.requires || ctx[rule.requires] !== host || !plausibleHost(host)) continue;
    } else if (!rule.hosts.includes(host)) {
      continue;
    }
    for (const pattern of rule.patterns) {
      const m = compiled(pattern)?.exec(path);
      if (!m) continue;
      const src = buildEmbed(rule, host, m, url.searchParams, anyHost);
      if (src) return { src, rule };
    }
  }
  return null;
}

function buildEmbed(
  rule: EmbedRule,
  host: string,
  m: RegExpExecArray,
  params: URLSearchParams,
  anyHost: boolean,
): string | null {
  const filled = rule.embed.replace(/\{(host|\d)\}/g, (_t, key: string) =>
    key === "host" ? host : (m[Number(key)] ?? ""),
  );
  const out = safeHttpsUrl(filled);
  if (!out) return null;
  // The player host is the template's own (or, for `{host}`, the matched one):
  // whatever a capture contains, it can only ever land in the path.
  const expected = rule.embed.includes("{host}") ? host : templateHost(rule.embed);
  if (!expected || out.hostname.toLowerCase() !== expected) return null;
  if (anyHost && !rule.embed.includes("{host}")) return null;
  out.hash = "";
  for (const name of rule.keepParams) {
    const value = params.get(name);
    if (value && SAFE_PARAM.test(value)) out.searchParams.set(name, value);
  }
  for (const [name, value] of Object.entries(rule.addParams)) out.searchParams.set(name, value);
  return out.href;
}

/** The literal host of an embed template (placeholders filled with a dummy). */
function templateHost(template: string): string | null {
  return safeHttpsUrl(template.replace(/\{\d\}/g, "x"))?.hostname.toLowerCase() ?? null;
}

/** The `src` of the first `<iframe>` in an oEmbed snippet — nothing else is read. */
export function iframeSrcOf(html: unknown, parse: HtmlParser = domParser): string | null {
  if (typeof html !== "string" || !html.trim()) return null;
  // Far beyond any real oEmbed snippet: refuse to parse it at all.
  if (html.length > getConfig().pipeline.videoResolver.maxEmbedHtmlLength) return null;
  const doc = parse(html);
  const src = doc?.querySelector("iframe")?.getAttribute("src");
  return src?.trim() || null;
}

/**
 * Whether a URL is a progressive video file a `<video>` element can play: https
 * and either a known extension or a declared video MIME type.
 */
export function isVideoFile(raw: unknown, type?: string): boolean {
  const url = safeHttpsUrl(raw);
  if (!url) return false;
  const { fileExtensions, fileTypes } = getConfig().pipeline.videoResolver;
  const declared = (type ?? "").split(";")[0]!.trim().toLowerCase();
  if (declared && fileTypes.includes(declared)) return true;
  const path = url.pathname.toLowerCase();
  return fileExtensions.some((ext) => path.endsWith(`.${ext}`));
}

/**
 * Seconds from a duration as pages state it: a number, digits ("7511"), or ISO
 * 8601 ("PT4M37S", "PT8419S", "P1DT2H"). 0 when unknown or unparseable.
 */
export function parseDuration(v: unknown): number {
  if (typeof v === "number") return Number.isFinite(v) && v > 0 ? v : 0;
  if (typeof v !== "string") return 0;
  const s = v.trim();
  if (/^\d+(\.\d+)?$/.test(s)) return Number(s);
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/i.exec(s);
  if (!m || s === "P" || /T$/i.test(s)) return 0;
  const [, d = "0", h = "0", min = "0", sec = "0"] = m;
  return Number(d) * 86400 + Number(h) * 3600 + Number(min) * 60 + Number(sec);
}

/** A positive dimension, else 0. */
function dim(v: unknown): number {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

/** A displayable poster URL (http/https only), or null. */
function posterOf(...candidates: (string | null | undefined)[]): string | null {
  for (const c of candidates) {
    const href = c ? httpUrl(c) : null;
    if (href) return href;
  }
  return null;
}

/**
 * The playable video of an item, or null when nothing playable is known (the
 * story then opens the site, as before). See the file comment for the rules.
 */
export function resolveVideo(sources: VideoSources, parse: HtmlParser = domParser): VideoInfo | null {
  const { card, page } = sources;
  const attachments = sources.attachments ?? [];
  const isPeertube =
    card && getConfig().pipeline.videoResolver.peertubeProviderNames.includes(card.providerName ?? "");
  const ctx: EmbedContext = {
    peertube: isPeertube ? (safeHttpsUrl(card.url)?.hostname.toLowerCase() ?? null) : null,
  };
  const pageDims = { width: dim(page?.width), height: dim(page?.height) };
  const cardDims = { width: dim(card?.width), height: dim(card?.height) };
  const duration = parseDuration(page?.durationSec);

  const player = findPlayer(sources, ctx, parse);
  const withPlayer = (...others: VideoSource[]): Pick<VideoInfo, "fallbacks"> => {
    const { kind, src, provider, rule } = player ?? {};
    const fallbacks = player ? [...others, { kind: kind!, src: src!, provider: provider!, rule: rule! }] : others;
    return fallbacks.length > 0 ? { fallbacks } : {};
  };

  // --- Files: a native attachment, then the page's own progressive file. ---
  const media = attachments.find((m) => (m.type === "video" || m.type === "gifv") && safeHttpsUrl(m.url));
  if (media) {
    const src = safeHttpsUrl(media.url)!.href;
    const original = safeHttpsUrl(media.remoteUrl)?.href ?? src;
    return {
      kind: "file",
      src,
      poster: posterOf(media.previewUrl),
      width: dim(media.width),
      height: dim(media.height),
      durationSec: media.type === "gifv" ? 0 : parseDuration(media.durationSec),
      provider: "",
      rule: "file",
      ...(media.type === "gifv" ? { loop: true } : {}),
      ...withPlayer(...(original !== src ? [{ kind: "file" as const, src: original, provider: "", rule: "file" }] : [])),
    };
  }
  for (const ref of page?.files ?? []) {
    if (!isVideoFile(ref.url, ref.type)) continue;
    return {
      kind: "file",
      src: safeHttpsUrl(ref.url)!.href,
      poster: posterOf(card?.image, page?.thumbnail),
      width: dim(ref.width) || pageDims.width,
      height: dim(ref.height) || pageDims.height,
      durationSec: duration,
      provider: sources.outlet ?? "",
      rule: "file",
      ...withPlayer(),
    };
  }
  return player && { ...player, poster: posterOf(card?.image, page?.thumbnail), durationSec: duration };
}

/** The first provider's player that may be embedded: from the card's oEmbed, the page's metadata, then the shared URL itself. */
function findPlayer(
  { card, page, pageUrl }: VideoSources,
  ctx: EmbedContext,
  parse: HtmlParser,
): (VideoSource & Pick<VideoInfo, "width" | "height">) | null {
  const pageDims = { width: dim(page?.width), height: dim(page?.height) };
  const cardDims = { width: dim(card?.width), height: dim(card?.height) };
  const candidates: { url: unknown; width: number; height: number }[] = [];
  if (card?.type === "video") {
    candidates.push({ url: iframeSrcOf(card.html, parse), ...cardDims });
    candidates.push({ url: card.embedUrl, ...cardDims });
  }
  for (const ref of page?.embeds ?? []) {
    candidates.push({ url: ref.url, width: dim(ref.width) || pageDims.width, height: dim(ref.height) || pageDims.height });
  }
  candidates.push({ url: pageUrl, ...(cardDims.width ? cardDims : pageDims) });
  if (card?.url) candidates.push({ url: card.url, ...(cardDims.width ? cardDims : pageDims) });

  for (const c of candidates) {
    const match = matchEmbed(c.url, ctx);
    if (!match) continue;
    return { kind: "iframe", src: match.src, width: c.width, height: c.height, provider: match.rule.provider, rule: match.rule.id };
  }
  return null;
}

/**
 * Check a stored video again right before it plays (the saved pool outlives
 * config changes): a file must still be a safe https URL; a player URL must
 * still be accepted — by the same rule, or one that builds the same player (a
 * youtu.be link's player URL is on youtube-nocookie.com, which the `youtube`
 * rule accepts) — and is rebuilt. Returns what may be loaded, with the rule
 * (for its Referer needs), or null to open the site.
 */
export function revalidate(video: Pick<VideoSource, "kind" | "src" | "rule">): { src: string; rule: EmbedRule | null } | null {
  if (video.kind === "file") {
    const url = safeHttpsUrl(video.src);
    return url ? { src: url.href, rule: null } : null;
  }
  const stored = embedRule(video.rule);
  if (!stored) return null;
  // The host was tied to the card's when the item was resolved (`EmbedContext`).
  const host = safeHttpsUrl(video.src)?.hostname.toLowerCase() ?? null;
  const match = matchEmbed(video.src, { peertube: stored.requires === "peertube" ? host : null });
  return match && match.rule.embed === stored.embed ? match : null;
}

/** A source that has just been checked; `rule` null: a file. */
export interface PlayableSource {
  src: string;
  rule: EmbedRule | null;
  provider: string;
}

/** Where a stored video may be loaded from, in the order to try: each source as `revalidate` lets it through. */
export function playableSources(video: VideoInfo): PlayableSource[] {
  return [video, ...(video.fallbacks ?? [])].flatMap((source) => {
    const checked = revalidate(source);
    return checked ? [{ ...checked, provider: source.provider }] : [];
  });
}
