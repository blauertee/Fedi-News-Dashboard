import type { NetBackend, NetRequest, NetResponse } from "./NetBackend.js";
import { capacitor } from "../native/capacitor.js";
import { truncateUtf8 } from "./FetchNetBackend.js";

/**
 * Android backend. The WebView's `fetch` is CORS-blocked, so requests go
 * through Capacitor's native HTTP plugin (`CapacitorHttp.request()`), which
 * adapts `{ data, status, headers, url }` onto `NetResponse`.
 *
 * Five things the native plugin does differently from `fetch`, all handled here
 * so callers can't tell the backends apart (compare `FetchNetBackend`):
 *
 *  - there is no `ok`, so it is synthesized from `status`;
 *  - header keys arrive in whatever case the server sent them, and the facade's
 *    contract is lower-case;
 *  - `data` is *already parsed* to an object when the response was JSON, so
 *    `text()` has to re-serialize rather than assume a string;
 *  - `Range` rides as a plain request header (native honors it, but returns the
 *    full body if the server ignores it — which is why the `rel="me"` sweep
 *    keeps a full-GET fallback).
 *  - the native plugin can't stream, so `maxBytes` is turned into the same
 *    `Range` header (a server that honours it never sends the rest) and the
 *    body is truncated to the cap afterwards; `readUntil` can't apply and is
 *    ignored.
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
      // Take the body as text and parse it here, so `text()` and `json()`
      // behave exactly as they do on the fetch backend.
      responseType: "text",
      ...(req.timeoutMs === undefined
        ? {}
        : { connectTimeout: req.timeoutMs, readTimeout: req.timeoutMs }),
    });

    const lowerCased: Record<string, string> = {};
    for (const [key, value] of Object.entries(res.headers ?? {})) {
      lowerCased[key.toLowerCase()] = value;
    }

    // `responseType: "text"` should yield a string, but the plugin still parses
    // JSON bodies on some paths; normalize both shapes to text once.
    const raw = typeof res.data === "string" ? res.data : JSON.stringify(res.data ?? "");
    const body = req.maxBytes ? truncateUtf8(raw, req.maxBytes) : raw;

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
