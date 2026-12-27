import type { NetBackend, NetRequest, NetResponse } from "./NetBackend.js";
import { ConcurrencyPool } from "./ConcurrencyPool.js";
import { RateLimitGate } from "./RateLimitGate.js";
import { NetworkError, toAppError } from "./NetErrors.js";
import { throwIfAborted } from "../sync/Deadline.js";
import type { StorageFacade } from "../storage/StorageFacade.js";
import { ACCESS_TOKEN } from "../storage/keys.js";

export interface NetFacadeOptions {
  /** In-flight cap for calls to the user's instance (API + OAuth). */
  apiConcurrency: number;
  /** Global in-flight cap for third-party page fetches (article scrapes). */
  scrapeConcurrency: number;
  /** In-flight cap per scraped host, inside the global scrape cap. */
  scrapePerHost: number;
  userAgent: string;
  /** The same for web pages (`scrape`, `page`), where it differs: Android, which can't leave that to a browser. */
  pageUserAgent?: string;
  /**
   * Timeout for calls to the user's instance (`api` / `request`) that don't
   * set their own. Without one a hung call would stall the refresh-lock holder
   * — and with it every other tab's refresh.
   */
  apiTimeoutMs: number;
  /**
   * Extra slack past a request's timeout after which the facade gives up on a
   * backend that doesn't honour it, freeing the pool slot.
   */
  deadlineGraceMs: number;
}

/**
 * The single seam every HTTPS request passes through. It centralizes the
 * cross-cutting concerns the rest of the app needs so they live in exactly one
 * place: bounded concurrency, bearer-token injection, rate-limit handling, and
 * default headers. Only the backend underneath changes per target.
 *
 * Traffic is split into two independent pools so a refresh's API calls never
 * queue behind slow article scrapes (and vice versa):
 *
 *  - **instance** (`api`, `request`) — the user's own server; `api()` also runs
 *    through the shared `RateLimitGate` (429 / `X-RateLimit-*`);
 *  - **scrape** (`scrape`) — arbitrary news sites, with an extra per-host cap so
 *    a burst of links to one outlet doesn't hammer it or hog the pool.
 *
 * Instance calls always carry a timeout (`apiTimeoutMs` unless the caller set
 * one); every request with a timeout (scrapes set their own) also gets a hard
 * deadline slightly past it, so a hung connection can neither pin a pool slot
 * nor stall the refresh. Failures surface as typed `AppError`s
 * (`NetErrors.ts`): no answer becomes `NetworkError` (`network` / `timeout`).
 */
export class NetFacade {
  private readonly apiPool: ConcurrencyPool;
  private readonly scrapePool: ConcurrencyPool;
  private readonly hostPools = new Map<string, { pool: ConcurrencyPool; users: number }>();
  /** Shared by every `api()` caller (timeline, stats, pending-card re-checks). */
  readonly rateLimits: RateLimitGate;

  constructor(
    private readonly backend: NetBackend,
    private readonly storage: StorageFacade,
    private readonly options: NetFacadeOptions,
    rateLimits: RateLimitGate = new RateLimitGate(),
  ) {
    this.apiPool = new ConcurrencyPool(options.apiConcurrency);
    this.scrapePool = new ConcurrencyPool(options.scrapeConcurrency);
    this.rateLimits = rateLimits;
  }

  /** Unauthenticated request to the user's instance (OAuth app registration, token exchange). */
  request(req: NetRequest): Promise<NetResponse> {
    const timed = this.withTimeout(req);
    return this.apiPool.run(() => this.send(this.withDefaults(timed)));
  }

  /**
   * Authenticated request to the user's instance API; injects the bearer token
   * and honours the host's rate-limit window — throws `RateLimitedError`
   * (without sending) while it is closed.
   */
  async api(req: NetRequest): Promise<NetResponse> {
    const token = await this.storage.get<string>("SECRET", ACCESS_TOKEN.key, ACCESS_TOKEN.rev);
    const host = hostOf(req.url);
    return this.apiPool.run(async () => {
      // Checked when the slot is granted, not when queued: requests queued
      // behind a 429 fail fast instead of each spending a request.
      this.rateLimits.assertOpen(host);
      const res = await this.send(
        this.withDefaults({
          ...this.withTimeout(req),
          headers: { ...req.headers, Authorization: `Bearer ${token ?? ""}` },
        }),
      );
      this.rateLimits.observe(host, res);
      return res;
    });
  }

  /**
   * Third-party page fetch (article scrape): scrape pool + per-host cap, no
   * auth. The page is read inside its slot, so the caps bound the downloads
   * themselves — not just the wait for the response headers.
   */
  scrape(req: NetRequest): Promise<NetResponse> {
    const host = hostOf(req.url);
    const entry = this.hostPools.get(host) ?? {
      pool: new ConcurrencyPool(this.options.scrapePerHost),
      users: 0,
    };
    entry.users++;
    this.hostPools.set(host, entry);
    // Host slot first, then a global slot: waiting on a busy host must not
    // hold a global slot other hosts could use.
    return entry.pool
      .run(() => this.scrapePool.run(() => this.sendAndRead(this.forPage(req))))
      .finally(() => {
        if (--entry.users === 0) this.hostPools.delete(host);
      });
  }

  /**
   * The page of a story the user has just opened: like `scrape`, but it doesn't queue
   * behind the pages a refresh is reading at the moment. Somebody is waiting for it.
   */
  page(req: NetRequest): Promise<NetResponse> {
    return this.sendAndRead(this.forPage(req));
  }

  private forPage(req: NetRequest): NetRequest {
    return this.withDefaults(req, this.options.pageUserAgent);
  }

  /** Default an instance call's timeout to `apiTimeoutMs`. */
  private withTimeout(req: NetRequest): NetRequest {
    return req.timeoutMs === undefined ? { ...req, timeoutMs: this.options.apiTimeoutMs } : req;
  }

  /**
   * Send through the backend, normalising failures to `AppError`s and racing a
   * hard deadline (`timeoutMs + deadlineGraceMs`): a backend that ignores its
   * timeout is abandoned, so the pool slot is released and the caller moves on.
   */
  private async send(req: NetRequest): Promise<NetResponse> {
    throwIfAborted(req.signal);
    let timer: ReturnType<typeof setTimeout> | null = null;
    const deadline =
      req.timeoutMs === undefined
        ? null
        : new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new NetworkError(`no answer from ${req.url} in time`, "timeout")),
              req.timeoutMs! + this.options.deadlineGraceMs,
            );
          });
    try {
      const request = this.backend.request(req);
      // An abandoned request may still fail later; that's expected, not unhandled.
      if (deadline) request.catch(() => undefined);
      return await (deadline ? Promise.race([request, deadline]) : request);
    } catch (err) {
      throw toAppError(err);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** `send`, then read a successful answer's body before resolving. */
  private async sendAndRead(req: NetRequest): Promise<NetResponse> {
    const res = await this.send(req);
    if (!res.ok) return res;
    try {
      const body = await res.text();
      return {
        ...res,
        text: () => Promise.resolve(body),
        json: <T = unknown>() => Promise.resolve(body).then((text) => JSON.parse(text) as T),
      };
    } catch (err) {
      throw toAppError(err);
    }
  }

  private withDefaults(req: NetRequest, userAgent = this.options.userAgent): NetRequest {
    return {
      ...req,
      headers: { "User-Agent": userAgent, ...req.headers },
    };
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}
