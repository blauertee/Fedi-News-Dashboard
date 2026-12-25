import type { NetFacade } from "../platform/net/NetFacade.js";

/**
 * Small pictures kept as `data:` URLs, so the start page can show them without
 * a request each time it opens (a shortcut's icon, the daily clip's still).
 * The type is taken from the bytes, never from what the server claims, and
 * only raster formats count — no SVG, which is a document rather than a picture.
 */

/** Media type by leading bytes, or null for anything that isn't a known raster image. */
export function sniffImageType(b: Uint8Array): string | null {
  const at = (offset: number, ...bytes: number[]): boolean => bytes.every((x, i) => b[offset + i] === x);
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (at(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (at(0, 0x47, 0x49, 0x46, 0x38)) return "image/gif";
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp";
  if (at(0, 0, 0, 1, 0) && b.length > 6) return "image/x-icon";
  return null;
}

/** The picture as a data URL, or null if it isn't one we show or is over `maxBytes`. */
export function toImageDataUrl(bytes: Uint8Array, maxBytes: number): string | null {
  if (bytes.length === 0 || bytes.length > maxBytes) return null;
  const type = sniffImageType(bytes);
  if (!type) return null;
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return `data:${type};base64,${btoa(binary)}`;
}

/** Strict check of a stored or imported picture: base64 raster data within the size limit. */
export function isImageDataUrl(v: unknown, maxBytes: number): v is string {
  if (typeof v !== "string" || v.length > Math.ceil(maxBytes / 3) * 4 + 40) return false;
  return /^data:image\/(?:png|jpeg|gif|webp|x-icon);base64,[A-Za-z0-9+/]+={0,2}$/.test(v);
}

/**
 * Download one picture (https, no cookies, at most `maxBytes`). Null for
 * anything else: missing, too large, not a picture, no answer.
 */
export async function fetchImageData(
  net: NetFacade,
  url: string,
  limits: { maxBytes: number; timeoutMs: number },
): Promise<string | null> {
  try {
    const res = await net.scrape({
      url,
      responseType: "bytes",
      timeoutMs: limits.timeoutMs,
      // One byte more than allowed tells "too large" from "exactly the limit".
      maxBytes: limits.maxBytes + 1,
    });
    if (!res.ok || !res.bytes || !res.finalUrl.startsWith("https:")) return null;
    return toImageDataUrl(await res.bytes(), limits.maxBytes);
  } catch {
    return null; // a picture is never worth an error message
  }
}
