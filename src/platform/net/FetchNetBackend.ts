import type { NetBackend, NetRequest, NetResponse } from "./NetBackend.js";

/**
 * Backend for the dev page *and* the browser extension — they run the same
 * code. Plain `fetch` already returns a real cross-origin `Response` in both;
 * only the *reason* it is allowed differs (web-security off vs
 * `host_permissions`), not the API.
 */
export class FetchNetBackend implements NetBackend {
  async request(req: NetRequest): Promise<NetResponse> {
    const controller = new AbortController();
    const timer = req.timeoutMs
      ? setTimeout(() => controller.abort(), req.timeoutMs)
      : null;

    const headers: Record<string, string> = { ...req.headers };
    if (req.rangeBytes) headers["Range"] = `bytes=0-${req.rangeBytes - 1}`;

    try {
      const res = await fetch(req.url, {
        method: req.method ?? "GET",
        headers,
        body: req.body,
        signal: controller.signal,
      });
      return wrapResponse(res);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}

function wrapResponse(res: Response): NetResponse {
  const headers: Record<string, string> = {};
  res.headers.forEach((value, key) => {
    headers[key.toLowerCase()] = value;
  });
  return {
    finalUrl: res.url,
    status: res.status,
    ok: res.ok,
    headers,
    text(): Promise<string> {
      return res.text();
    },
    json<T = unknown>(): Promise<T> {
      return res.json() as Promise<T>;
    },
  };
}
