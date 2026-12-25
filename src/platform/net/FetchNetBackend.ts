import type { NetBackend, NetRequest, NetResponse } from "./NetBackend.js";

/**
 * Backend for the dev page *and* the browser extension — they run the same
 * code. Plain `fetch` already returns a real cross-origin `Response` in both;
 * only the *reason* it is allowed differs (web-security off vs
 * `host_permissions`), not the API.
 *
 * The timeout covers the whole exchange — headers **and** body — so a server
 * that sends headers promptly and then trickles the body can't pin a pool slot.
 * `maxBytes` / `readUntil` are honoured by streaming the body and cancelling the
 * download as soon as either says stop.
 */
export class FetchNetBackend implements NetBackend {
  async request(req: NetRequest): Promise<NetResponse> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | null = req.timeoutMs
      ? setTimeout(() => controller.abort(), req.timeoutMs)
      : null;
    const done = (): void => {
      if (timer) clearTimeout(timer);
      timer = null;
    };

    const headers: Record<string, string> = { ...req.headers };
    if (req.rangeBytes) headers["Range"] = `bytes=0-${req.rangeBytes - 1}`;

    try {
      const res = await fetch(req.url, {
        method: req.method ?? "GET",
        headers,
        body: req.body,
        signal: controller.signal,
        // Never send the browser's cookies for these sites: the API
        // authenticates with the bearer token, and an article page is read
        // as an anonymous visitor would see it (docs/PRIVACY.md).
        credentials: "omit",
      });
      return wrapResponse(res, req, done);
    } catch (err) {
      done();
      throw err;
    }
  }
}

function wrapResponse(res: Response, req: NetRequest, done: () => void): NetResponse {
  const headers: Record<string, string> = {};
  res.headers.forEach((value, key) => {
    headers[key.toLowerCase()] = value;
  });
  return {
    finalUrl: res.url,
    status: res.status,
    ok: res.ok,
    headers,
    async text(): Promise<string> {
      try {
        return req.maxBytes || req.readUntil
          ? await readCapped(res, req.maxBytes ?? Infinity, req.readUntil)
          : await res.text();
      } finally {
        done();
      }
    },
    async json<T = unknown>(): Promise<T> {
      try {
        return (await res.json()) as T;
      } finally {
        done();
      }
    },
    async bytes(): Promise<Uint8Array> {
      try {
        return await readBytes(res, req.maxBytes ?? Infinity);
      } finally {
        done();
      }
    },
  };
}

/** The body as bytes; the download is cancelled once `maxBytes` are in hand. */
async function readBytes(res: Response, maxBytes: number): Promise<Uint8Array> {
  if (!res.body) return new Uint8Array(await res.arrayBuffer()).subarray(0, maxBytes);
  const reader = res.body.getReader();
  let out = new Uint8Array(0);
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return out;
    out = concat(out, value.subarray(0, maxBytes - out.byteLength));
    if (out.byteLength >= maxBytes) {
      await reader.cancel().catch(() => undefined);
      return out;
    }
  }
}

/** How much of a page a browser looks through for its `<meta charset>` (HTML standard). */
const CHARSET_PRESCAN_BYTES = 1024;

/**
 * Read at most `maxBytes` of the body, decoded in the charset the page declares
 * (some German news sites still serve ISO-8859-1), and stop early when `until`
 * says so. Cancels the stream on an early stop so the rest of the page is never
 * downloaded.
 */
export async function readCapped(
  res: Response,
  maxBytes: number,
  until?: (soFar: string) => boolean,
): Promise<string> {
  if (!res.body) {
    const full = await res.text();
    return truncateUtf8(full, maxBytes);
  }
  const reader = res.body.getReader();
  const contentType = res.headers.get("content-type");
  let decoder: TextDecoder | null = null;
  let head = new Uint8Array(0); // held back until the charset is known
  let text = "";
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    let chunk = value;
    if (bytes + chunk.byteLength > maxBytes) chunk = chunk.subarray(0, maxBytes - bytes);
    bytes += chunk.byteLength;
    if (!decoder) {
      head = concat(head, chunk);
      if (head.byteLength < CHARSET_PRESCAN_BYTES && bytes < maxBytes) continue;
      decoder = decoderFor(contentType, head);
      chunk = head;
    }
    text += decoder.decode(chunk, { stream: true });
    if (bytes >= maxBytes || until?.(text)) {
      await reader.cancel().catch(() => undefined);
      break;
    }
  }
  // A body shorter than the prescan never got a decoder in the loop.
  if (!decoder) return decoderFor(contentType, head).decode(head);
  return text + decoder.decode();
}

/**
 * The decoder for a page: a byte-order mark wins, then the `charset` of the
 * `Content-Type` header, then a `<meta charset>` near the start; UTF-8 when
 * nothing (or nothing known) is declared.
 */
function decoderFor(contentType: string | null, head: Uint8Array): TextDecoder {
  const utf8Bom = head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf;
  const start = new TextDecoder("latin1").decode(head.subarray(0, CHARSET_PRESCAN_BYTES));
  const declared = utf8Bom
    ? "utf-8"
    : (/charset\s*=\s*["']?\s*([\w.:-]+)/i.exec(contentType ?? "") ??
        /<meta\b[^>]*\bcharset\s*=\s*["']?\s*([\w.:-]+)/i.exec(start))?.[1];
  try {
    return new TextDecoder(declared ?? "utf-8");
  } catch {
    return new TextDecoder("utf-8"); // a label no browser knows
  }
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(a.byteLength + b.byteLength);
  out.set(a);
  out.set(b, a.byteLength);
  return out;
}

/** Trim a string so its UTF-8 encoding is at most `maxBytes` (no-op if it fits). */
export function truncateUtf8(text: string, maxBytes: number): string {
  if (!Number.isFinite(maxBytes)) return text;
  const encoded = new TextEncoder().encode(text);
  if (encoded.byteLength <= maxBytes) return text;
  return new TextDecoder("utf-8").decode(encoded.subarray(0, maxBytes));
}
