import type { NetBackend, NetRequest, NetResponse } from "./NetBackend.js";
import { ConcurrencyPool } from "./ConcurrencyPool.js";
import { RateLimitGate } from "./RateLimitGate.js";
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
    return this.apiPool.run(() => this.backend.request(this.withDefaults(req)));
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
      const res = await this.backend.request(
        this.withDefaults({
          ...req,
          headers: { ...req.headers, Authorization: `Bearer ${token ?? ""}` },
        }),
      );
      this.rateLimits.observe(host, res);
      return res;
    });
  }

  /** Third-party page fetch (article scrape): scrape pool + per-host cap, no auth. */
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
      .run(() => this.scrapePool.run(() => this.backend.request(this.withDefaults(req))))
      .finally(() => {
        if (--entry.users === 0) this.hostPools.delete(host);
      });
  }

  private withDefaults(req: NetRequest): NetRequest {
    return {
      ...req,
      headers: { "User-Agent": this.options.userAgent, ...req.headers },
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
