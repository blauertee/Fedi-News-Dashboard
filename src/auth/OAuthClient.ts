import type { NetFacade } from "../platform/net/NetFacade.js";
import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import { ACCESS_TOKEN } from "../platform/storage/keys.js";
import { generatePkcePair } from "./Pkce.js";
import { AppError, HttpError } from "../platform/net/NetErrors.js";
import { getConfig } from "../config/Config.js";
import { createLogger } from "../util/log.js";

const log = createLogger("oauth");

// SECRET-tier schema revisions; bump when a value's shape changes (see AGENTS.md).
// `accessToken` is shared with NetFacade via storage/keys.ts.
const INSTANCE_REV = 1;
const PKCE_VERIFIER_REV = 1;
const OAUTH_INSTANCE_REV = 1;
// 2: registrations remember their scopes (a read-only registration from
// before following existed is dropped and the app registered again).
const CREDENTIALS_REV = 2;
const TOKEN_SCOPES_REV = 1;

export interface InstanceCredentials {
  instance: string;
  clientId: string;
  clientSecret: string;
  /** The scopes the app was registered with — the most a sign-in can grant. */
  scopes: string;
}

/** Whether a granted scope list covers `write:follows` (`write`, or the legacy `follow`). */
export function coversFollow(scopes: string[]): boolean {
  return scopes.some((s) => s === "write:follows" || s === "write" || s === "follow");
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
 *
 * Failures are typed (`NetErrors.ts`): a non-2xx answer is an `HttpError`, an
 * unreachable instance a `NetworkError`, and a flow that can't finish (lost
 * pending state, no token in the answer) an `AppError` of kind `signIn` — so
 * the UI can say something useful instead of showing raw HTTP text.
 */
export class OAuthClient {
  constructor(
    private readonly net: NetFacade,
    private readonly storage: StorageFacade,
  ) {}

  /** The current session (token + instance), or null if not logged in. */
  async currentSession(): Promise<Session | null> {
    const instance = await this.storage.get<string>("SECRET", "instance", INSTANCE_REV);
    const token = await this.storage.get<string>("SECRET", ACCESS_TOKEN.key, ACCESS_TOKEN.rev);
    const session = instance && token ? { instance, token } : null;
    log.silly("currentSession", { hasSession: session !== null, instance });
    return session;
  }

  /**
   * Whether the current token may follow accounts (Discover). Tokens from
   * before following existed were granted `read` only and stored no scope
   * list — they read as "no"; the fix is signing in again (same instance,
   * profile kept), which asks for the configured scopes.
   */
  async canFollow(): Promise<boolean> {
    const scopes = await this.storage.get<string[]>("SECRET", "tokenScopes", TOKEN_SCOPES_REV);
    return scopes !== null && coversFollow(scopes);
  }

  /** The instance a started-but-unfinished login is for (to name it in errors). */
  async pendingInstance(): Promise<string | null> {
    return this.storage.get<string>("SECRET", "oauthInstance", OAUTH_INSTANCE_REV);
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
    await this.storage.set("SECRET", "pkceVerifier", pkce.verifier, PKCE_VERIFIER_REV);
    await this.storage.set("SECRET", "oauthInstance", instance, OAUTH_INSTANCE_REV);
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
    const instance = await this.storage.get<string>("SECRET", "oauthInstance", OAUTH_INSTANCE_REV);
    if (!instance) throw new AppError("no pending OAuth login (missing oauthInstance)", "signIn");
    const creds = await this.loadCredentials(instance);
    if (!creds) throw new AppError(`no client credentials cached for ${instance}`, "signIn");
    const verifier = await this.storage.get<string>("SECRET", "pkceVerifier", PKCE_VERIFIER_REV);
    if (!verifier) throw new AppError("missing PKCE verifier", "signIn");

    log.info("completeLogin: exchanging authorization code", { instance });
    const { token, scopes } = await this.exchangeCode(creds, code, redirectUri, verifier);
    await this.storage.set("SECRET", ACCESS_TOKEN.key, token, ACCESS_TOKEN.rev);
    await this.storage.set("SECRET", "tokenScopes", scopes, TOKEN_SCOPES_REV);
    await this.storage.set("SECRET", "instance", instance, INSTANCE_REV);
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

  /**
   * `POST /api/v1/apps`, cached per instance in tier SECRET. A server refuses
   * to authorize scopes the app wasn't registered with, so a cached
   * registration for other scopes (e.g. read-only, from before following
   * existed) is replaced by a fresh one.
   */
  private async registerApp(
    instance: string,
    redirectUri: string,
  ): Promise<InstanceCredentials> {
    const scopes = getConfig().auth.scopes;
    const cached = await this.loadCredentials(instance);
    if (cached && cached.scopes === scopes) {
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
        client_name: getConfig().auth.appName,
        redirect_uris: redirectUri,
        scopes,
        website: getConfig().auth.appWebsite,
      }),
    });
    if (!res.ok) throw new HttpError(`app registration failed: HTTP ${res.status}`, res.status);
    const body = await res.json<{ client_id: string; client_secret: string }>();
    const creds: InstanceCredentials = {
      instance,
      clientId: body.client_id,
      clientSecret: body.client_secret,
      scopes,
    };
    await this.storage.set("SECRET", credentialsKey(instance), creds, CREDENTIALS_REV);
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
      scope: getConfig().auth.scopes,
      code_challenge: challenge,
      code_challenge_method: "S256",
    });
    return `https://${creds.instance}/oauth/authorize?${params.toString()}`;
  }

  /**
   * `POST /oauth/token`; returns the access token and the scopes it was
   * granted (the answer's `scope`; servers that leave it out granted what was
   * asked for).
   */
  private async exchangeCode(
    creds: InstanceCredentials,
    code: string,
    redirectUri: string,
    verifier: string,
  ): Promise<{ token: string; scopes: string[] }> {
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
        scope: getConfig().auth.scopes,
      }),
    });
    if (!res.ok) throw new HttpError(`token exchange failed: HTTP ${res.status}`, res.status);
    const body = await res.json<{ access_token?: string; scope?: string }>();
    if (!body.access_token) throw new AppError("token exchange returned no access_token", "signIn");
    const scopes = (body.scope ?? getConfig().auth.scopes).split(/[\s,+]+/).filter(Boolean);
    log.debug("token exchange succeeded", { instance: creds.instance, scopes });
    return { token: body.access_token, scopes };
  }

  private loadCredentials(instance: string): Promise<InstanceCredentials | null> {
    return this.storage.get<InstanceCredentials>("SECRET", credentialsKey(instance), CREDENTIALS_REV);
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
