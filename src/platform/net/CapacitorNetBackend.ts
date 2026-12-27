import type { NetBackend, NetRequest, NetResponse } from "./NetBackend.js";
import { capacitor, type NativeHttpResponse } from "../native/capacitor.js";
import { decodePage, truncateUtf8 } from "./FetchNetBackend.js";
import { NetworkError } from "./NetErrors.js";

/**
 * Android backend. The WebView's `fetch` is CORS-blocked, so requests go
 * through Capacitor's native HTTP plugin (`CapacitorHttp.request()`), which
 * adapts `{ data, status, headers, url }` onto `NetResponse`.
 *
 * Seven things the native plugin does differently from `fetch`, all handled here
 * so callers can't tell the backends apart (compare `FetchNetBackend`):
 *
 *  - there is no `ok`, so it is synthesized from `status`;
 *  - header keys arrive in whatever case the server sent them, and the facade's
 *    contract is lower-case;
 *  - `data` is *already parsed* to an object when the response was JSON, so
 *    `text()` has to re-serialize rather than assume a string;
 *  - `Range` rides as a plain request header (native honors it, but returns the
 *    full body if the server ignores it);
 *  - the native plugin can't stream, so `maxBytes` is turned into the same
 *    `Range` header (a server that honours it never sends the rest) and the
 *    body is truncated to the cap afterwards; `readUntil` can't apply and is
 *    ignored;
 *  - it reads every text as UTF-8. Web pages — the requests with a `maxBytes` —
 *    are therefore asked for as bytes and decoded here, in the charset they
 *    declare: some German news sites still serve ISO-8859-1;
 *  - a request without an answer rejects with an exception of its own, not with
 *    `fetch`'s `TypeError` or `AbortError`, by which the app tells "no connection"
 *    and "too slow" from its own mistakes.
 *
 * Cookies: the native side of this app switches off the process-wide cookie jar
 * Capacitor installs (android/…/MainActivity.java), so nothing sent from here
 * carries any, as with `credentials: "omit"` on the fetch backend.
 *
 * The global `CapacitorHttp` fetch/XHR patch stays **disabled** in
 * `capacitor.config.ts`: it would shadow `fetch` underneath the facade rather
 * than plug into it, and the facade is the seam the whole app is built on.
 */
export class CapacitorNetBackend implements NetBackend {
  async request(req: NetRequest): Promise<NetResponse> {
    const headers: Record<string, string> = { ...req.headers };
    const rangeBytes = req.rangeBytes ?? req.maxBytes;
    if (rangeBytes) headers["Range"] = `bytes=0-${rangeBytes - 1}`;

    const res = await capacitor().Plugins.CapacitorHttp.request({
      url: req.url,
      method: req.method ?? "GET",
      headers,
      ...(req.body === undefined ? {} : { data: req.body }),
      // Never "json": the body is parsed here, so `text()` and `json()` behave
      // exactly as they do on the fetch backend.
      responseType: req.maxBytes ? "arraybuffer" : "text",
      ...(req.timeoutMs === undefined
        ? {}
        : { connectTimeout: req.timeoutMs, readTimeout: req.timeoutMs }),
    }).catch((err: unknown) => {
      throw noAnswer(err);
    });

    const lowerCased: Record<string, string> = {};
    for (const [key, value] of Object.entries(res.headers ?? {})) {
      lowerCased[key.toLowerCase()] = value;
    }
    const body = bodyOf(res, lowerCased["content-type"] ?? null, req.maxBytes);

    return {
      finalUrl: res.url || req.url,
      status: res.status,
      ok: res.status >= 200 && res.status < 300,
      headers: lowerCased,
      text(): Promise<string> {
        return Promise.resolve(body);
      },
      json<T = unknown>(): Promise<T> {
        return Promise.resolve(JSON.parse(body) as T);
      },
    };
  }
}

/** Java's exceptions, by their class (`code`), as the app's own; what isn't about the connection stays as it is. */
function noAnswer(err: unknown): unknown {
  const { code = "", message = "" } = (err ?? {}) as { code?: unknown; message?: unknown };
  if (/timeout/i.test(String(code))) return new NetworkError(String(message), "timeout");
  // Unknown host, connection refused or reset, TLS: java.net, javax.net.ssl, java.io.
  if (/^(?:UnknownHost|Connect|NoRouteToHost|PortUnreachable|Socket|Http|SSL\w*|CertPathValidator|EOF|IO)Exception$/.test(String(code))) return new NetworkError(String(message), "network");
  return err;
}

/** The body as text, whichever of its shapes the plugin chose for it. */
function bodyOf(res: NativeHttpResponse, contentType: string | null, maxBytes: number | undefined): string {
  // JSON was parsed on the way, whatever was asked for.
  if (typeof res.data !== "string") return JSON.stringify(res.data ?? "");
  if (!maxBytes) return res.data;
  // Bytes come as base64 — but an error page, and JSON the plugin couldn't parse, as plain text.
  const isText = res.status >= 400 || /application\/json/i.test(contentType ?? "");
  const bytes = isText ? null : fromBase64(res.data);
  return bytes ? decodePage(contentType, bytes, maxBytes) : truncateUtf8(res.data, maxBytes);
}

/** The bytes behind a base64 text (Android breaks it into lines), or null if it is none. */
function fromBase64(text: string): Uint8Array | null {
  try {
    const binary = atob(text);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}
