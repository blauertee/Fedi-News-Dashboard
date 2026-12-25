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
  /** `"bytes"`: read the body with `bytes()` (pictures) instead of `text()` / `json()`. */
  responseType?: "text" | "json" | "bytes";
  /**
   * Hard cap on the body bytes `text()` reads. Backends that can stream (fetch)
   * stop reading — and cancel the download — once the cap is reached; backends
   * that can't (the native bridge) send `Range: bytes=0-(maxBytes-1)` instead
   * and truncate whatever comes back. The result is the decoded prefix, never
   * an error. Unset = read the whole body. A capped read is decoded in the
   * charset the page declares (fetch only; the native bridge assumes UTF-8).
   */
  maxBytes?: number;
  /**
   * Optional early stop for a streamed `text()`: called with the decoded text
   * read so far after each chunk; returning `true` ends the read (the
   * connection is cancelled). Ignored by backends that can't stream.
   */
  readUntil?: (soFar: string) => boolean;
  /** Not sent any more once this aborts (`NetFacade`, when its turn in the queue comes). */
  signal?: AbortSignal;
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
  /**
   * The raw body, at most `maxBytes` of it. Only for requests with
   * `responseType: "bytes"`, and absent where the backend can't hand over
   * binary data (the native bridge).
   */
  bytes?(): Promise<Uint8Array>;
}

export interface NetBackend {
  request(req: NetRequest): Promise<NetResponse>;
}
