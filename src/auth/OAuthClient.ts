import type { NetFacade } from "../platform/net/NetFacade.js";
import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import { ACCESS_TOKEN } from "../platform/storage/keys.js";
import type { AuthReturn } from "./AuthFlow.js";
import { generatePkcePair, randomToken } from "./Pkce.js";
import { AppError, HttpError } from "../platform/net/NetErrors.js";
import { getConfig } from "../config/Config.js";
import { createLogger } from "../util/log.js";

const log = createLogger("oauth");

// SECRET-tier schema revisions; bump when a value's shape changes (see AGENTS.md).
// `accessToken` is shared with NetFacade via storage/keys.ts.
const INSTANCE_REV = 1;
const PKCE_VERIFIER_REV = 1;
const OAUTH_STATE_REV = 1;
const OAUTH_INSTANCE_REV = 1;
/**
 * Rev 3: what the registration was made for (redirect URI, scopes), and when.
 * Two development branches each wrote a different shape as rev 2.
 */
const CREDENTIALS_REV = 3;
const TOKEN_SCOPES_REV = 1;

export interface InstanceCredentials {
  instance: string;
  clientId: string;
  clientSecret: string;
  /** The redirect URI and scopes registered — a sign-in with others needs a new
   *  one (a server refuses to authorize scopes the app wasn't registered with). */
  redirectUri: string;
  scopes: string;
  /** Epoch ms. */
  registeredAt: number;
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
 * pending instance + client creds + PKCE verifier + `state` are persisted to
 * SECRET on `beginLogin` and re-read on `completeLogin`. The `state` must come
 * back unchanged: it ties the answer to the login *this* app started (PKCE
 * alone wouldn't — servers without it ignore the challenge).
 *
 * Failures are typed (`NetErrors.ts`): a non-2xx answer is an `HttpError`, an
 * unreachable instance a `NetworkError`, and a flow that can't finish (lost
 * pending state, no token in the answer) an `AppError` of kind `signIn` — so
 * the UI can say something useful instead of showing raw HTTP text.
 *
 * **Read-only fallback.** Following (Discover) needs write scopes, and some
 * servers don't know them. Reading the news doesn't need them, so a server that
 * refuses the scopes is asked again for `auth.readOnlyScopes`: here if it
 * refuses to register the app, in the `AuthFlow` if its authorize page does.
 * What was granted is recorded as always, so Discover offers "Allow following",
 * which asks for all scopes again.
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
   * Step 1: register the app on the instance, generate a PKCE pair and state,
   * stash the pending login, and return the authorize URL to redirect to.
   */
  async beginLogin(instanceInput: string, redirectUri: string): Promise<string> {
    const instance = normalizeInstance(instanceInput);
    log.info("beginLogin", { instance, redirectUri });
    const creds = await this.registerApp(instance, redirectUri);
    const pkce = await generatePkcePair();
    const state = randomToken();
    await this.storage.set("SECRET", "pkceVerifier", pkce.verifier, PKCE_VERIFIER_REV);
    await this.storage.set("SECRET", "oauthState", state, OAUTH_STATE_REV);
    await this.storage.set("SECRET", "oauthInstance", instance, OAUTH_INSTANCE_REV);
    const url = this.authorizeUrl(creds, redirectUri, pkce.challenge, state);
    log.debug("authorize URL built", { url });
    return url;
  }

  /**
   * Step 2 (after the redirect returns with `?code`): check the `state`,
   * exchange the code for a token and persist the session. Reads the pending
   * login back from SECRET since the redirect wiped memory.
   */
  async completeLogin(answer: AuthReturn, redirectUri: string): Promise<Session> {
    const instance = await this.storage.get<string>("SECRET", "oauthInstance", OAUTH_INSTANCE_REV);
    if (!instance) throw new AppError("no pending OAuth login (missing oauthInstance)", "signIn");
    const creds = await this.loadCredentials(instance);
    if (!creds) throw new AppError(`no client credentials cached for ${instance}`, "signIn");
    const verifier = await this.storage.get<string>("SECRET", "pkceVerifier", PKCE_VERIFIER_REV);
    if (!verifier) throw new AppError("missing PKCE verifier", "signIn");
    const state = await this.storage.get<string>("SECRET", "oauthState", OAUTH_STATE_REV);
    if (!state || answer.state !== state) throw new AppError("OAuth state mismatch", "signIn");

    log.info("completeLogin: exchanging authorization code", { instance });
    const asked = answer.scopes ?? creds.scopes;
    const { token, scopes } = await this.exchangeCode(creds, answer.code, redirectUri, verifier, asked);
    await this.storage.set("SECRET", ACCESS_TOKEN.key, token, ACCESS_TOKEN.rev);
    await this.storage.set("SECRET", "tokenScopes", scopes, TOKEN_SCOPES_REV);
    await this.storage.set("SECRET", "instance", instance, INSTANCE_REV);
    await this.storage.delete("SECRET", "pkceVerifier");
    await this.storage.delete("SECRET", "oauthState");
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
   * Register for the configured scopes — or for reading only if the server won't
   * have those. It says so with a 400 or 422, which can mean other things too,
   * in words that depend on its version and language; so the second attempt,
   * which differs in nothing but the scopes, is what tells. If that fails as
   * well, the scopes weren't it, and the first answer is the one to report.
   */
  private async registerApp(instance: string, redirectUri: string): Promise<InstanceCredentials> {
    const { scopes, readOnlyScopes } = getConfig().auth;
    try {
      return await this.registerFor(scopes, instance, redirectUri);
    } catch (err) {
      const refused = err instanceof HttpError && (err.status === 400 || err.status === 422);
      if (!refused || scopes === readOnlyScopes) throw err;
      log.info("registration refused; trying again for reading only", { instance, status: err.status });
      return this.registerFor(readOnlyScopes, instance, redirectUri).catch(() => {
        throw err;
      });
    }
  }

  /**
   * `POST /api/v1/apps`, or the registration a recent attempt made: servers
   * allow only a few in a row, so trying again must not need another. One made
   * for other scopes (read-only, from before following existed) or another
   * redirect URI is of no use, and an older one isn't trusted — it may be gone
   * on the server, and then the authorize page only shows an error, every time.
   * The credentials are stored for the exchange after the redirect and for
   * revoking the token.
   */
  private async registerFor(
    scopes: string,
    instance: string,
    redirectUri: string,
  ): Promise<InstanceCredentials> {
    const { registrationReuseMs } = getConfig().auth;
    const recent = await this.loadCredentials(instance);
    const age = recent ? Date.now() - recent.registeredAt : Infinity;
    if (
      recent?.redirectUri === redirectUri &&
      recent.scopes === scopes &&
      age >= 0 &&
      age < registrationReuseMs
    ) {
      log.debug("reusing a recent app registration", { instance });
      return recent;
    }
    log.info("registering app on instance", { instance, redirectUri, scopes });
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
    const body = await res
      .json<{ client_id?: string; client_secret?: string } | null>()
      .catch(() => null);
    // Any website may answer 200 with a page of its own.
    if (!body?.client_id || !body.client_secret) {
      throw new AppError(`${instance} didn't answer like a Mastodon server`, "notFound");
    }
    const creds: InstanceCredentials = {
      instance,
      clientId: body.client_id,
      clientSecret: body.client_secret,
      redirectUri,
      scopes,
      registeredAt: Date.now(),
    };
    await this.storage.set("SECRET", credentialsKey(instance), creds, CREDENTIALS_REV);
    log.debug("registered client credentials", {
      instance,
      clientId: creds.clientId,
    });
    return creds;
  }

  private authorizeUrl(
    creds: InstanceCredentials,
    redirectUri: string,
    challenge: string,
    state: string,
  ): string {
    const params = new URLSearchParams({
      response_type: "code",
      client_id: creds.clientId,
      redirect_uri: redirectUri,
      scope: creds.scopes,
      code_challenge: challenge,
      code_challenge_method: "S256",
      state,
    });
    return `https://${creds.instance}/oauth/authorize?${params.toString()}`;
  }

  /**
   * `POST /oauth/token`; returns the access token and the scopes it was
   * granted (the answer's `scope`; servers that leave it out granted what was
   * `asked` for).
   */
  private async exchangeCode(
    creds: InstanceCredentials,
    code: string,
    redirectUri: string,
    verifier: string,
    asked: string,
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
        scope: asked,
      }),
    });
    if (!res.ok) throw new HttpError(`token exchange failed: HTTP ${res.status}`, res.status);
    const body = await res.json<{ access_token?: string; scope?: string }>();
    if (!body.access_token) throw new AppError("token exchange returned no access_token", "signIn");
    const scopes = (body.scope ?? asked).split(/[\s,+]+/).filter(Boolean);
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

/**
 * The server in whatever the user typed: a bare domain, a full address
 * (`https://M.social/@me`), or their handle (`@me@m.social`). Throws (kind
 * `notFound`) when there is no domain in it.
 */
export function normalizeInstance(raw: string): string {
  const host = raw
    .trim()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, "")
    .replace(/[/?#].*$/, "")
    .replace(/^.*@/, "")
    .replace(/\.$/, "");
  try {
    const url = new URL(`https://${host}`);
    if (url.hostname.includes(".") || url.hostname === "localhost") return url.host;
  } catch {
    // not a host name at all (spaces, …)
  }
  throw new AppError(`not a server address: ${raw}`, "notFound");
}

function form(fields: Record<string, string>): string {
  return new URLSearchParams(fields).toString();
}
