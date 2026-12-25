import type { NetFacade } from "../platform/net/NetFacade.js";
import { fetchImageData } from "./imageData.js";
import { getConfig } from "../config/Config.js";
import { createLogger } from "../util/log.js";

const log = createLogger("shortcuts");

/**
 * The icon a site publishes for itself, fetched from the site — never from an
 * icon service, which would learn the person's pages — and only when a
 * shortcut is added or its address changed. Its page is read once to find the
 * icon it names, else `/favicon.ico` is tried. Icons on other hosts are
 * ignored. Null when there is none; the tile then shows its initial.
 */
export async function fetchSiteIcon(net: NetFacade, pageUrl: string): Promise<string | null> {
  const { timeoutMs, maxPageBytes, maxIconBytes } = getConfig().startPage.shortcuts.icon;
  let base = pageUrl;
  let html = "";
  try {
    const res = await net.scrape({ url: pageUrl, timeoutMs, maxBytes: maxPageBytes, readUntil: (t) => /<\/head>/i.test(t) });
    if (res.ok) {
      html = await res.text();
      base = res.finalUrl || pageUrl;
    }
  } catch (err) {
    log.info("couldn't read the page for its icon", String(err));
  }
  for (const url of iconCandidates(html, base)) {
    const icon = await fetchImageData(net, url, { maxBytes: maxIconBytes, timeoutMs });
    if (icon) return icon;
  }
  return null;
}

/** Icons tried at most: the best the page names, and `/favicon.ico`. */
const MAX_CANDIDATES = 3;

/**
 * Icon addresses named in a page's head, best first (a size near a button's,
 * then whatever there is), limited to https on the site's own host or its
 * parent / sub-domains, with `/favicon.ico` last. Pure.
 */
export function iconCandidates(html: string, baseUrl: string): string[] {
  let base: URL;
  try {
    base = new URL(baseUrl);
  } catch {
    return [];
  }
  const found: { url: string; score: number }[] = [];
  for (const [tag] of html.matchAll(/<link\b[^>]{0,2000}>/gi)) {
    const rel = attr(tag, "rel").toLowerCase().split(/\s+/);
    const touch = rel.includes("apple-touch-icon");
    if (!touch && !rel.includes("icon")) continue;
    const href = attr(tag, "href");
    if (!href || /\bsvg\b/i.test(attr(tag, "type")) || /\.svg(?:[?#]|$)/i.test(href)) continue;
    let url: URL;
    try {
      url = new URL(href.replace(/&amp;/g, "&"), base);
    } catch {
      continue;
    }
    if (url.protocol !== "https:" || !sameSite(url.hostname, base.hostname)) continue;
    const size = Number(/(\d+)x\d+/i.exec(attr(tag, "sizes"))?.[1] ?? (touch ? 180 : 32));
    // Sharp on a large button without being a poster: around 96 px.
    found.push({ url: url.href, score: -Math.abs(size - 96) });
  }
  const best = found.sort((a, b) => b.score - a.score).map((f) => f.url);
  return [...new Set([...best.slice(0, MAX_CANDIDATES - 1), new URL("/favicon.ico", base).href])];
}

/** The same host, or one a sub-domain of the other (`static.zdf.de` / `zdf.de`, ignoring `www.`). */
function sameSite(a: string, b: string): boolean {
  const [x, y] = [a, b].map((h) => h.toLowerCase().replace(/^www\./, "")) as [string, string];
  return x === y || x.endsWith(`.${y}`) || y.endsWith(`.${x}`);
}

function attr(tag: string, name: string): string {
  const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag);
  return (m?.[1] ?? m?.[2] ?? m?.[3] ?? "").trim();
}
