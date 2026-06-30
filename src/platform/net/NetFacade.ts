import type { NetBackend, NetRequest, NetResponse } from "./NetBackend.js";
import { ConcurrencyPool } from "./ConcurrencyPool.js";
import type { StorageFacade } from "../storage/StorageFacade.js";
import { ACCESS_TOKEN } from "../storage/keys.js";

export interface NetFacadeOptions {
  concurrency: number;
  userAgent: string;
}

/**
 * The single seam every HTTPS request passes through. It centralizes the
 * cross-cutting concerns the rest of the app needs so they live in exactly one
 * place: a bounded concurrency pool, bearer-token injection, and default
 * headers. Only the backend underneath changes per target.
 */
export class NetFacade {
  private readonly pool: ConcurrencyPool;

  constructor(
    private readonly backend: NetBackend,
    private readonly storage: StorageFacade,
    private readonly options: NetFacadeOptions,
  ) {
    this.pool = new ConcurrencyPool(options.concurrency);
  }

  /** Raw request through the pool (no auth). Used by scrapes and the rel="me" sweep. */
  request(req: NetRequest): Promise<NetResponse> {
    return this.pool.run(() => this.backend.request(this.withDefaults(req)));
  }

  /** Authenticated request to the user's instance API; injects the bearer token. */
  async api(req: NetRequest): Promise<NetResponse> {
    const token = await this.storage.get<string>("SECRET", ACCESS_TOKEN.key, ACCESS_TOKEN.rev);
    return this.request({
      ...req,
      headers: { ...req.headers, Authorization: `Bearer ${token ?? ""}` },
    });
  }

  private withDefaults(req: NetRequest): NetRequest {
    return {
      ...req,
      headers: { "User-Agent": this.options.userAgent, ...req.headers },
    };
  }
}
