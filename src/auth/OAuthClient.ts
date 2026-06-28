import type { NetFacade } from "../platform/net/NetFacade.js";
import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import { generatePkcePair } from "./Pkce.js";
import { createLogger } from "../util/log.js";

const log = createLogger("oauth");

export interface InstanceCredentials {
  instance: string;
  clientId: string;
  clientSecret: string;
}

export interface Session {
  instance: string;
  token: string;
}

/**
 * Per-instance OAuth. There is no global Fediverse login: each instance is
 * registered dynamically (`POST /api/v1/apps`), then the authorization-code
 * flow runs with PKCE. Tokens, client creds, and instance all land in tier
 * SECRET. The redirect URI differs per target (dev page origin, extension
 * identity URL, Android deep link) so it is injected by the caller, never
 * assumed here.
 *
 * The flow spans a full-page redirect, which wipes in-memory state, so the
 * pending instance + client creds + PKCE verifier are persisted to SECRET on
 * `beginLogin` and re-read on `completeLogin`.
 */
export class OAuthClient {
  private static readonly SCOPES = "read read:statuses read:accounts read:follows";
  private static readonly APP_NAME = "Fedi News Dashboard";
  private static readonly APP_WEBSITE =
    "https://github.com/blauertee/fedi-news-dashboard";

  constructor(
    private readonly net: NetFacade,
    private readonly storage: StorageFacade,
  ) {}

  /** The current session (token + instance), or null if not logged in. */
  async currentSession(): Promise<Session | null> {
    const instance = await this.storage.get<string>("SECRET", "instance");
    const token = await this.storage.get<string>("SECRET", "accessToken");
    const session = instance && token ? { instance, token } : null;
    log.silly("currentSession", { hasSession: session !== null, instance });
    return session;
  }

  /**
   * Step 1: register the app on the instance (cached), generate a PKCE pair,
   * stash the pending instance, and return the authorize URL to redirect to.
   */
  async beginLogin(instanceInput: string, redirectUri: string): Promise<string> {
    const instance = normalizeInstance(instanceInput);
    log.info("beginLogin", { instance, redirectUri });
    const creds = await this.registerApp(instance, redirectUri);
    const pkce = await generatePkcePair();
    await this.storage.set("SECRET", "pkceVerifier", pkce.verifier);
    await this.storage.set("SECRET", "oauthInstance", instance);
    const url = this.authorizeUrl(creds, redirectUri, pkce.challenge);
    log.debug("authorize URL built", { url });
    return url;
  }

  /**
   * Step 2 (after the redirect returns with `?code`): exchange the code for a
   * token and persist the session. Reads the pending instance, cached creds,
   * and PKCE verifier back from SECRET since the redirect wiped memory.
   */
  async completeLogin(code: string, redirectUri: string): Promise<Session> {
    const instance = await this.storage.get<string>("SECRET", "oauthInstance");
    if (!instance) throw new Error("no pending OAuth login (missing oauthInstance)");
    const creds = await this.loadCredentials(instance);
    if (!creds) throw new Error(`no client credentials cached for ${instance}`);
    const verifier = await this.storage.get<string>("SECRET", "pkceVerifier");
    if (!verifier) throw new Error("missing PKCE verifier");

    log.info("completeLogin: exchanging authorization code", { instance });
    const token = await this.exchangeCode(creds, code, redirectUri, verifier);
    await this.storage.set("SECRET", "accessToken", token);
    await this.storage.set("SECRET", "instance", instance);
    await this.storage.delete("SECRET", "pkceVerifier");
    await this.storage.delete("SECRET", "oauthInstance");
    log.info("login complete", { instance });
    return { instance, token };
  }

  /** Revoke the token (best effort) and wipe the session. */
  async logout(): Promise<void> {
    const session = await this.currentSession();
    if (session) {
      const creds = await this.loadCredentials(session.instance);
      if (creds) {
        try {
          await this.net.request({
            url: `https://${session.instance}/oauth/revoke`,
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: form({
              client_id: creds.clientId,
              client_secret: creds.clientSecret,
              token: session.token,
            }),
          });
          log.info("token revoked", { instance: session.instance });
        } catch (err) {
          log.warn("token revoke failed; wiping session anyway", err);
        }
      }
    }
    await this.storage.wipeSession();
    log.info("session wiped");
  }

  // --- primitives ---

  /** `POST /api/v1/apps`, cached per instance in tier SECRET. */
  private async registerApp(
    instance: string,
    redirectUri: string,
  ): Promise<InstanceCredentials> {
    const cached = await this.loadCredentials(instance);
    if (cached) {
      log.debug("using cached client credentials", { instance });
      return cached;
    }
    log.info("registering app on instance", { instance, redirectUri });
    const res = await this.net.request({
      url: `https://${instance}/api/v1/apps`,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      responseType: "json",
      body: JSON.stringify({
        client_name: OAuthClient.APP_NAME,
        redirect_uris: redirectUri,
        scopes: OAuthClient.SCOPES,
        website: OAuthClient.APP_WEBSITE,
      }),
    });
    if (!res.ok) throw new Error(`app registration failed: HTTP ${res.status}`);
    const body = await res.json<{ client_id: string; client_secret: string }>();
    const creds: InstanceCredentials = {
      instance,
      clientId: body.client_id,
      clientSecret: body.client_secret,
    };
    await this.storage.set("SECRET", credentialsKey(instance), creds);
    log.debug("registered + cached client credentials", {
      instance,
      clientId: creds.clientId,
    });
    return creds;
  }

  private authorizeUrl(
    creds: InstanceCredentials,
    redirectUri: string,
    challenge: string,
  ): string {
    const params = new URLSearchParams({
      response_type: "code",
      client_id: creds.clientId,
      redirect_uri: redirectUri,
      scope: OAuthClient.SCOPES,
      code_challenge: challenge,
      code_challenge_method: "S256",
    });
    return `https://${creds.instance}/oauth/authorize?${params.toString()}`;
  }

  /** `POST /oauth/token`; returns the access token. */
  private async exchangeCode(
    creds: InstanceCredentials,
    code: string,
    redirectUri: string,
    verifier: string,
  ): Promise<string> {
    const res = await this.net.request({
      url: `https://${creds.instance}/oauth/token`,
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      responseType: "json",
      body: form({
        grant_type: "authorization_code",
        client_id: creds.clientId,
        client_secret: creds.clientSecret,
        redirect_uri: redirectUri,
        code,
        code_verifier: verifier,
        scope: OAuthClient.SCOPES,
      }),
    });
    if (!res.ok) throw new Error(`token exchange failed: HTTP ${res.status}`);
    const body = await res.json<{ access_token?: string }>();
    if (!body.access_token) throw new Error("token exchange returned no access_token");
    log.debug("token exchange succeeded", { instance: creds.instance });
    return body.access_token;
  }

  private loadCredentials(instance: string): Promise<InstanceCredentials | null> {
    return this.storage.get<InstanceCredentials>("SECRET", credentialsKey(instance));
  }
}

function credentialsKey(instance: string): string {
  return `client:${instance}`;
}

/** Strip scheme, trailing slashes, and case so `https://M.social/` -> `m.social`. */
function normalizeInstance(raw: string): string {
  return raw.trim().replace(/^https?:\/\//, "").replace(/\/+$/, "").toLowerCase();
}

function form(fields: Record<string, string>): string {
  return new URLSearchParams(fields).toString();
}
