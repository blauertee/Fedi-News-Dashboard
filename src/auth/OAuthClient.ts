import type { NetFacade } from "../platform/net/NetFacade.js";
import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import { generatePkcePair } from "./Pkce.js";

export interface InstanceCredentials {
  instance: string;
  clientId: string;
  clientSecret: string;
}

/**
 * Per-instance OAuth. There is no global Fediverse login: each instance is
 * registered dynamically (`POST /api/v1/apps`), then the authorization-code
 * flow runs with PKCE. Tokens, client creds, scopes, and instance all land in
 * tier SECRET. Redirect handling differs per target (dev page, extension
 * identity URL, Android deep link) so it is injected, never assumed here.
 */
export class OAuthClient {
  private static readonly SCOPES = "read read:statuses read:accounts read:follows";

  constructor(
    private readonly net: NetFacade,
    private readonly storage: StorageFacade,
  ) {}

  /** Dynamic app registration, cached per instance. */
  async registerApp(
    _instance: string,
    _redirectUri: string,
  ): Promise<InstanceCredentials> {
    throw new Error("OAuthClient.registerApp not implemented (Phase 1B)");
  }

  /** Build the authorize URL (with PKCE challenge) the user is sent to. */
  async buildAuthorizeUrl(
    _creds: InstanceCredentials,
    _redirectUri: string,
  ): Promise<string> {
    const pkce = await generatePkcePair();
    await this.storage.set("SECRET", "pkceVerifier", pkce.verifier);
    void this.net;
    void OAuthClient.SCOPES;
    throw new Error("OAuthClient.buildAuthorizeUrl not implemented (Phase 1B)");
  }

  /** Exchange the returned code for an access token; persist to tier SECRET. */
  async exchangeCode(
    _creds: InstanceCredentials,
    _code: string,
    _redirectUri: string,
  ): Promise<void> {
    throw new Error("OAuthClient.exchangeCode not implemented (Phase 1B)");
  }

  /** Revoke the token (`/oauth/revoke`) and wipe the session. */
  async logout(): Promise<void> {
    await this.storage.wipeSession();
  }
}
