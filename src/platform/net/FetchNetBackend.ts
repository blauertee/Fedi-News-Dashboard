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
  };
}

/**
 * Read at most `maxBytes` of the body, decoding as UTF-8 (what `Response.text()`
 * does too), and stop early when `until` says so. Cancels the stream on an early
 * stop so the rest of the page is never downloaded.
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
  const decoder = new TextDecoder("utf-8");
  let text = "";
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    let chunk = value;
    if (bytes + chunk.byteLength > maxBytes) chunk = chunk.subarray(0, maxBytes - bytes);
    bytes += chunk.byteLength;
    text += decoder.decode(chunk, { stream: true });
    if (bytes >= maxBytes || until?.(text)) {
      await reader.cancel().catch(() => undefined);
      break;
    }
  }
  return text + decoder.decode();
}

/** Trim a string so its UTF-8 encoding is at most `maxBytes` (no-op if it fits). */
export function truncateUtf8(text: string, maxBytes: number): string {
  if (!Number.isFinite(maxBytes)) return text;
  const encoded = new TextEncoder().encode(text);
  if (encoded.byteLength <= maxBytes) return text;
  return new TextDecoder("utf-8").decode(encoded.subarray(0, maxBytes));
}
