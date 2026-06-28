/**
 * The network seam. Every HTTPS request goes through one async facade; only the
 * backend underneath changes per target (see README "Network / transport
 * facade"). Callers never touch `fetch` directly.
 */

export interface NetRequest {
  url: string;
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  body?: string;
  /** Uniform timeout (AbortController / native). */
  timeoutMs?: number;
  /** Cap the download with `Range: bytes=0-N` — used by the rel="me" sweep. */
  rangeBytes?: number;
  responseType?: "text" | "json";
}

export interface NetResponse {
  /** After redirects — needed for canonical URLs. */
  finalUrl: string;
  status: number;
  ok: boolean;
  /** Lower-cased header keys. */
  headers: Record<string, string>;
  text(): Promise<string>;
  json<T = unknown>(): Promise<T>;
}

export interface NetBackend {
  request(req: NetRequest): Promise<NetResponse>;
}
