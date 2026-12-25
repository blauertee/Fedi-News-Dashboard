import type { NetFacade } from "../../platform/net/NetFacade.js";
import type { DailyClipConfig } from "../../config/Config.js";
import type { DailyClipProvider } from "./DailyClipProvider.js";
import type { DailyClip } from "./dailyClip.js";
import { HttpError } from "../../platform/net/NetErrors.js";
import { isVideoFile, revalidate } from "../../pipeline/VideoResolver.js";
import type { VideoInfo } from "../../domain/models.js";
import { getConfig } from "../../config/Config.js";
import { httpUrl } from "../../util/url.js";
import { tidyText } from "../text.js";

/**
 * A daily clip from the outlet's own **video podcast feed** (RSS 2.0): the
 * channel an outlet publishes for other programs to play its editions from,
 * small (3 KB for tagesschau in 100 Sekunden), with a plain mp4 per edition.
 * tagesschau's app interface (`/api2u/channels`) lists the same files, but it is
 * documented only by third parties and nobody promises it to other apps.
 */
export class PodcastClipProvider implements DailyClipProvider {
  constructor(private readonly net: NetFacade) {}

  async latest(clip: DailyClipConfig): Promise<DailyClip | null> {
    const { timeoutMs, maxFeedBytes } = getConfig().startPage.dailyClip;
    const res = await this.net.scrape({ url: clip.feedUrl, timeoutMs, maxBytes: maxFeedBytes });
    if (!res.ok) throw new HttpError(`clip feed ${clip.id}: HTTP ${res.status}`, res.status);
    return parsePodcast(await res.text(), clip);
  }
}

/** Longest title kept; feeds are remote text. */
const MAX_TITLE_CHARS = 120;

/** The newest entry whose title matches and whose enclosure is a playable https video file. */
export function parsePodcast(xml: string, clip: DailyClipConfig): DailyClip | null {
  const wanted = new RegExp(clip.titlePattern, "i");
  let newest: DailyClip | null = null;
  // A feed cut off at `maxFeedBytes` just loses its last, incomplete entry.
  for (const entry of xml.split(/<item[\s>]/).slice(1)) {
    const end = entry.indexOf("</item>");
    if (end < 0) continue;
    const item = entry.slice(0, end);
    const title = tidyText(elementText(item, "title"), MAX_TITLE_CHARS);
    const publishedAt = Date.parse(elementText(item, "pubDate"));
    if (!wanted.test(title) || Number.isNaN(publishedAt)) continue;
    if (newest && publishedAt <= newest.publishedAt) continue;
    const src = attribute(item, "enclosure", "url");
    if (!isVideoFile(src, attribute(item, "enclosure", "type"))) continue;
    const poster = stillUrl(attribute(item, "itunes:image", "href"));
    const video: VideoInfo = {
      kind: "file",
      src,
      poster,
      width: 0,
      height: 0,
      durationSec: seconds(elementText(item, "itunes:duration")),
      provider: clip.sourceName,
      rule: "file",
    };
    if (!revalidate(video)) continue;
    newest = {
      clipId: clip.id,
      title,
      publishedAt,
      durationSec: video.durationSec,
      poster,
      posterData: null,
      video,
      sourceName: clip.sourceName,
      sourceUrl: httpUrl(elementText(item, "link")) ?? clip.homeUrl,
    };
  }
  return newest;
}

/** The still in the size we show, not the feed's 3000 px original. */
function stillUrl(raw: string): string | null {
  const href = httpUrl(raw);
  if (!href?.startsWith("https:")) return null;
  const url = new URL(href);
  if (url.searchParams.has("width")) url.searchParams.set("width", String(getConfig().startPage.dailyClip.posterWidthPx));
  return url.href;
}

/** `itunes:duration`: seconds, MM:SS or HH:MM:SS; 0 when unreadable. */
function seconds(text: string): number {
  if (!/^\d+(?::\d{1,2}){0,2}$/.test(text)) return 0;
  return text.split(":").reduce((total, part) => total * 60 + Number(part), 0);
}

// The few fields needed are read directly rather than through `DOMParser`,
// which feeds don't get in the Node tests. Everything read ends up as text or
// as a checked URL, never as markup.

/** The text of the first `<name>` element, CDATA unwrapped, entities decoded. */
function elementText(xml: string, name: string): string {
  const open = new RegExp(`<${name}(?:\\s[^>]*)?>`).exec(xml);
  if (!open) return "";
  const from = open.index + open[0].length;
  const to = xml.indexOf(`</${name}>`, from);
  if (to < 0) return "";
  const text = xml.slice(from, to).trim();
  return text.startsWith("<![CDATA[") && text.endsWith("]]>") ? text.slice(9, -3).trim() : decodeEntities(text);
}

/** An attribute of the first `<name …>` element, entities decoded. */
function attribute(xml: string, name: string, attr: string): string {
  const tag = new RegExp(`<${name}\\s[^>]*>`).exec(xml)?.[0] ?? "";
  const m = new RegExp(`\\s${attr}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(tag);
  return decodeEntities(m?.[1] ?? m?.[2] ?? "").trim();
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function decodeEntities(text: string): string {
  return text.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|(amp|lt|gt|quot|apos));/gi, (whole, hex, dec, name) => {
    if (name) return ENTITIES[String(name).toLowerCase()] ?? whole;
    const code = hex ? parseInt(hex, 16) : Number(dec);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
  });
}
