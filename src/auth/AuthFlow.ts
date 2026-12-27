import { webext } from "../platform/ext/webext.js";
import { capacitor, type NativeListener } from "../platform/native/capacitor.js";
import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import { AppError } from "../platform/net/NetErrors.js";
import { getConfig } from "../config/Config.js";
import { createLogger } from "../util/log.js";

const log = createLogger("auth-flow");

/** The authorize page the dev page has gone to (tier SECRET, until it is back). */
const AUTHORIZE_URL_KEY = "oauthAuthorizeUrl";
const AUTHORIZE_URL_REV = 1;

/** What the instance sent back to the redirect URI. */
export interface AuthReturn {
  code: string;
  /** Echo of the `state` on the authorize URL; `OAuthClient` checks it. */
  state: string | null;
  /** The scopes the authorize page was asked for in the end (`readOnlyRetry`). */
  scopes?: string;
}

/**
 * The OAuth *redirect* seam — the one auth detail that is genuinely
 * target-specific (README "OAuth-first account model"). `OAuthClient` builds the
 * authorize/token URLs from an injected `redirect_uri`; this capability decides
 * how the user is actually sent through the authorize page and how the returned
 * `code` comes back. Selected once in `Bootstrap`, like the net/storage seams.
 *
 * Each one also asks again for reading only if the instance answers that it
 * doesn't know the scopes (`readOnlyRetry`): the caller just gets the answer.
 */
export interface AuthFlow {
  /** The `redirect_uri` to register with the instance and use in OAuth URLs. */
  redirectUri(): string;
  /**
   * Send the user through the instance's authorize page and resolve with its
   * answer, or `null` when the mechanism completes out-of-band (the dev page's
   * full-page redirect, where the code arrives on the next load via
   * `codeFromReturn`). Rejects (kind `signIn`) if the user closed the window or
   * said no there.
   */
  authorize(authorizeUrl: string): Promise<AuthReturn | null>;
  /**
   * On startup: the instance's answer if this load is an OAuth return, else
   * `null`. Async because Android may have been cold-started *by* the deep link,
   * and the launch URL is only readable through an async bridge call.
   */
  codeFromReturn(): Promise<AuthReturn | null>;
  /** Clear the OAuth return marker from the URL (dev page); no-op elsewhere. */
  clearReturn(): void;
}

/**
 * Dev page + standalone build: a full-page redirect to the instance, then the
 * `?code` query param on the reloaded page.
 */
export class WebRedirectAuthFlow implements AuthFlow {
  constructor(private readonly storage: StorageFacade) {}

  redirectUri(): string {
    return `${location.origin}/`;
  }

  async authorize(authorizeUrl: string): Promise<AuthReturn | null> {
    // What was asked is gone with the page, and the answer doesn't repeat it.
    await this.storage.set("SECRET", AUTHORIZE_URL_KEY, authorizeUrl, AUTHORIZE_URL_REV);
    location.assign(authorizeUrl); // navigates away; the page unloads
    return new Promise<AuthReturn | null>(() => {}); // never resolves — code arrives on reload
  }

  async codeFromReturn(): Promise<AuthReturn | null> {
    const asked = await this.storage.get<string>("SECRET", AUTHORIZE_URL_KEY, AUTHORIZE_URL_REV);
    const again = asked && readOnlyRetry(location.href, asked);
    if (again) return this.authorize(again); // off to the instance once more
    const answer = returnFromUrl(location.href, asked ?? undefined);
    if (answer && asked) await this.storage.delete("SECRET", AUTHORIZE_URL_KEY);
    return answer;
  }

  clearReturn(): void {
    history.replaceState({}, "", this.redirectUri());
  }
}

/**
 * Browser extension: `identity.launchWebAuthFlow` opens the authorize page in a
 * managed popup and returns the redirect URL (to the extension's own
 * `chromiumapp.org` / `getRedirectURL()` origin) carrying the `?code` inline —
 * no navigation of the dashboard page.
 */
export class ExtensionAuthFlow implements AuthFlow {
  redirectUri(): string {
    return webext().identity.getRedirectURL();
  }

  authorize(authorizeUrl: string): Promise<AuthReturn | null> {
    return authorizeIn(authorizeUrl, async (url) => {
      try {
        return await webext().identity.launchWebAuthFlow({ url, interactive: true });
      } catch (err) {
        // The browsers reject with a plain Error when the window is closed.
        throw new AppError(`sign-in window: ${String(err)}`, "signIn");
      }
    });
  }

  async codeFromReturn(): Promise<AuthReturn | null> {
    return null;
  }

  clearReturn(): void {
    /* nothing to clear — the popup handled the return out of band */
  }
}

/**
 * Android (Capacitor): the authorize page opens in a **Chrome Custom Tab**, not
 * the app's WebView — a WebView navigation would tear down the running app, and
 * instances rightly distrust embedded webviews for login. The instance then
 * redirects to the app's custom scheme (`auth.androidRedirectUri`), Android
 * hands that URL to the app through the manifest's deep-link intent-filter, and
 * the `appUrlOpen` event carries the `?code` back.
 *
 * Same shape as `ExtensionAuthFlow` — `authorize()` resolves with the code — so
 * `App.beginLogin` needs no target-specific branch.
 */
export class CapacitorAuthFlow implements AuthFlow {
  redirectUri(): string {
    return getConfig().auth.androidRedirectUri;
  }

  authorize(authorizeUrl: string): Promise<AuthReturn | null> {
    return authorizeIn(authorizeUrl, (url) => this.openTab(url));
  }

  /**
   * Show the page in a Custom Tab; resolves with the deep link it ends in, or rejects
   * (kind `signIn`) if the user closes the tab.
   */
  private async openTab(authorizeUrl: string): Promise<string> {
    const { Browser, App } = capacitor().Plugins;
    const state = paramsOf(authorizeUrl)?.get("state");

    // Subscribe *before* opening: the OS can deliver the deep link faster than
    // this promise is awaited. `addListener` returns its handle synchronously —
    // not a promise, despite the type Capacitor advertises (see NativeListener) —
    // so `.remove()` is called directly on it, never chained through `.then()`.
    const listeners: NativeListener[] = [];
    const returned = new Promise<string>((resolve, reject) => {
      listeners.push(
        // Android keeps a link that came while nobody listened: the late answer to an
        // earlier try, which must not pass for the answer to this one.
        App.addListener("appUrlOpen", ({ url }) => paramsOf(url)?.get("state") === state && resolve(url)),
        // Also comes when the redirect has put the tab away: then the link is just about to arrive, or has.
        Browser.addListener("browserFinished", () => {
          setTimeout(() => reject(new AppError("the sign-in page was closed", "signIn")), getConfig().auth.closedTabGraceMs);
        }),
      );
    });
    returned.catch(() => undefined); // may be settled before anybody waits for it

    try {
      await Browser.open({ url: authorizeUrl });
      return await returned;
    } finally {
      for (const listener of listeners) listener.remove();
      await Browser.close().catch(() => {
        /* already dismissed by the redirect — nothing to close */
      });
    }
  }

  /** Cold start: the app was launched *by* the redirect, so read the launch URL. */
  async codeFromReturn(): Promise<AuthReturn | null> {
    const launch = await capacitor().Plugins.App.getLaunchUrl();
    return launch ? returnFromUrl(launch.url) : null;
  }

  clearReturn(): void {
    /* nothing to clear — the code arrived out of band, not in the page URL */
  }
}

/** Go through the authorize page with `open` (which resolves with the redirect URL) — twice, if the scopes are refused. */
async function authorizeIn(authorizeUrl: string, open: (url: string) => Promise<string>): Promise<AuthReturn> {
  const redirect = await open(authorizeUrl);
  const again = readOnlyRetry(redirect, authorizeUrl);
  return again ? answerOrThrow(await open(again), again) : answerOrThrow(redirect, authorizeUrl);
}

/**
 * The authorize URL to try next if the instance refused `asked` because of its
 * scopes (OAuth's `error=invalid_scope`): the same request for
 * `auth.readOnlyScopes`. Null for every other answer — a "no" from the user
 * (`access_denied`) stays one —, for one that doesn't belong to this request
 * (`state`), and when reading was all that had been asked for.
 */
export function readOnlyRetry(redirect: string, asked: string): string | null {
  const answer = paramsOf(redirect);
  const request = paramsOf(asked);
  if (answer?.get("error") !== "invalid_scope" || !request?.get("state")) return null;
  if (answer.get("state") !== request.get("state")) return null;
  const { readOnlyScopes } = getConfig().auth;
  if (request.get("scope") === readOnlyScopes) return null;
  log.info("the instance refuses the scopes; asking for reading only");
  const again = new URL(asked);
  again.searchParams.set("scope", readOnlyScopes);
  return again.href;
}

/** The `?code` + `?state` of a redirect URL (any scheme), or null if it carries no code. */
function returnFromUrl(url: string, asked?: string): AuthReturn | null {
  const params = paramsOf(url);
  const code = params?.get("code");
  if (!code) return null;
  const scopes = asked && paramsOf(asked)?.get("scope");
  return { code, state: params!.get("state"), ...(scopes ? { scopes } : {}) };
}

/** The answer in a redirect URL; without a code the user said no (`?error=access_denied`). */
function answerOrThrow(url: string, asked: string): AuthReturn {
  const answer = returnFromUrl(url, asked);
  if (!answer) throw new AppError("the instance returned no authorization code", "signIn");
  return answer;
}

function paramsOf(url: string): URLSearchParams | null {
  try {
    return new URL(url).searchParams;
  } catch {
    return null;
  }
}
