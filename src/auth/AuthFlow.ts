import { webext } from "../platform/ext/webext.js";
import { capacitor } from "../platform/native/capacitor.js";
import { AppError } from "../platform/net/NetErrors.js";
import { getConfig } from "../config/Config.js";

/** What the instance sent back to the redirect URI. */
export interface AuthReturn {
  code: string;
  /** Echo of the `state` on the authorize URL; `OAuthClient` checks it. */
  state: string | null;
}

/**
 * The OAuth *redirect* seam — the one auth detail that is genuinely
 * target-specific (README "OAuth-first account model"). `OAuthClient` builds the
 * authorize/token URLs from an injected `redirect_uri`; this capability decides
 * how the user is actually sent through the authorize page and how the returned
 * `code` comes back. Selected once in `Bootstrap`, like the net/storage seams.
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
  redirectUri(): string {
    return `${location.origin}/`;
  }

  async authorize(authorizeUrl: string): Promise<AuthReturn | null> {
    location.assign(authorizeUrl); // navigates away; the page unloads
    return new Promise<AuthReturn | null>(() => {}); // never resolves — code arrives on reload
  }

  async codeFromReturn(): Promise<AuthReturn | null> {
    return returnFromUrl(location.href);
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

  async authorize(authorizeUrl: string): Promise<AuthReturn | null> {
    let redirect: string;
    try {
      redirect = await webext().identity.launchWebAuthFlow({ url: authorizeUrl, interactive: true });
    } catch (err) {
      // The browsers reject with a plain Error when the window is closed.
      throw new AppError(`sign-in window: ${String(err)}`, "signIn");
    }
    return answerOrThrow(redirect);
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

  async authorize(authorizeUrl: string): Promise<AuthReturn | null> {
    const { Browser, App } = capacitor().Plugins;

    // Subscribe *before* opening: the OS can deliver the deep link faster than
    // this promise is awaited, and an event fired into no listener is lost.
    // `addListener` returns its handle synchronously — not a promise, despite
    // the type Capacitor advertises (see NativeApp) — so `.remove()` is called
    // directly on it once we're done, never chained through `.then()`. `handle`
    // is captured in an outer variable (not referenced from inside the
    // executor) because a `Promise` executor runs synchronously, before its
    // own `const` binding is initialized.
    let handle: { remove(): void } | undefined;
    const returned = new Promise<string>((resolve) => {
      handle = App.addListener("appUrlOpen", ({ url }) => resolve(url));
    });

    await Browser.open({ url: authorizeUrl });
    const url = await returned;
    handle?.remove();
    await Browser.close().catch(() => {
      /* already dismissed by the redirect — nothing to close */
    });
    return answerOrThrow(url);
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

/** The `?code` + `?state` of a redirect URL (any scheme), or null if it carries no code. */
function returnFromUrl(url: string): AuthReturn | null {
  try {
    const params = new URL(url).searchParams;
    const code = params.get("code");
    return code ? { code, state: params.get("state") } : null;
  } catch {
    return null;
  }
}

/** The answer in a redirect URL; without a code the user said no (`?error=access_denied`). */
function answerOrThrow(url: string): AuthReturn {
  const answer = returnFromUrl(url);
  if (!answer) throw new AppError("the instance returned no authorization code", "signIn");
  return answer;
}
