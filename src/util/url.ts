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

/** Registrable-ish domain from a URL: hostname without a leading `www.`. */
export function domainOf(raw: string): string {
  try {
    return new URL(raw).hostname.replace(/^www\./, "");
  } catch {
    return raw;
  }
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
