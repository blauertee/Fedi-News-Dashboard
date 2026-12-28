import { getConfig } from "../config/Config.js";

/** Normalize a URL for dedup: drop hash, common tracking params, trailing slash. */
export function canonicalUrl(raw: string): string {
  try {
    const url = new URL(raw);
    url.hash = "";
    const tracking = getConfig().url.trackingParams;
    for (const param of [...url.searchParams.keys()]) {
      if (tracking.some((p) => (p.endsWith("_") ? param.startsWith(p) : param === p))) {
        url.searchParams.delete(param);
      }
    }
    let out = url.toString();
    if (out.endsWith("/")) out = out.slice(0, -1);
    return out;
  } catch {
    return raw;
  }
}

/** Registrable-ish domain from a URL: hostname without a leading `www.` (or the root's trailing dot, which would dodge a block). */
export function domainOf(raw: string): string {
  try {
    return new URL(raw).hostname.replace(/^www\.|\.$/g, "");
  } catch {
    return raw;
  }
}

/** Second-level registries under which sites register: `bbc.co.uk`, not `co.uk`. */
export const SECOND_LEVEL_REGISTRY = /\.(?:co|com|org|net|gov|ac|gv|or)\.[a-z]{2}$/;

/** The part of a host name somebody registered: `sport.tagesschau.de` → `tagesschau.de`. */
export function registrableDomain(host: string): string {
  return host.split(".").slice(SECOND_LEVEL_REGISTRY.test(host) ? -3 : -2).join(".");
}

/**
 * Whether `raw`'s host is one of `hosts` or a subdomain of one
 * (`m.youtube.com` matches `youtube.com`; `notyoutube.com` and
 * `youtube.com.evil.tld` don't). Never a substring match.
 */
export function hostMatches(raw: string, hosts: readonly string[]): boolean {
  let host: string;
  try {
    host = new URL(raw).hostname.toLowerCase();
  } catch {
    return false;
  }
  return hosts.some((h) => {
    const want = h.toLowerCase();
    return host === want || host.endsWith(`.${want}`);
  });
}

/**
 * The serialized `href` of `raw` if it is an absolute http(s) URL, else `null`.
 * Use before putting a URL from remote content into an attribute or CSS, so
 * `javascript:`/`data:` and unparseable values are dropped.
 */
export function httpUrl(raw: string): string | null {
  try {
    const url = new URL(raw);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
}

/**
 * Whether `host` is a name on the public internet — not an IP address, a bare
 * name (`router`) or a home / office network's suffix (`suffixes`). Checked
 * before contacting a server whose name comes from somebody else's data.
 */
export function isPublicHost(host: string, suffixes: string[]): boolean {
  const h = host.toLowerCase().replace(/\.$/, "");
  // The last label of a public name is never a number, which rules out IPv4 (and "[" IPv6).
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z][a-z0-9-]*$/.test(h)) return false;
  return !suffixes.some((s) => h === s || h.endsWith(`.${s}`));
}

/** Remove the invisible characters that reverse or re-order the text after them. */
export function stripBidiControls(s: string): string {
  return s.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "");
}

/**
 * Remove brackets with nothing in them, also inside each other: what is left of "franceinfo [🤖]"
 * once the emoji is gone.
 */
export function stripEmptyBrackets(s: string): string {
  return s.replace(/\s*[([{<](?:[\s([{<]*[)\]}>])+/gu, "");
}

/** Plain, whitespace-collapsed text from an HTML fragment (e.g. a post body). */
export function textFromHtml(html: string): string {
  if (!html) return "";
  let text: string;
  try {
    text = new DOMParser().parseFromString(html, "text/html").body.textContent ?? "";
  } catch {
    text = html.replace(/<[^>]*>/g, " ");
  }
  return text.replace(/\s+/g, " ").trim();
}

/** Truncate to `max` chars on a word boundary, adding an ellipsis if cut. */
export function truncate(s: string, max: number): string {
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  const lastSpace = cut.lastIndexOf(" ");
  const minBreak = max * getConfig().url.truncateMinBreakFraction;
  return (lastSpace > minBreak ? cut.slice(0, lastSpace) : cut).trimEnd() + "…";
}

/** Escape text for safe interpolation into innerHTML. */
export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
