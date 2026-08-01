import { webext } from "../platform/ext/webext.js";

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
   * Send the user through the instance's authorize page and resolve with the
   * auth `code`, or `null` when the mechanism completes out-of-band (the dev
   * page's full-page redirect, where the code arrives on the next load via
   * `codeFromReturn`).
   */
  authorize(authorizeUrl: string): Promise<string | null>;
  /** On startup: the auth `code` if this load is an OAuth return, else `null`. */
  codeFromReturn(): string | null;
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

  async authorize(authorizeUrl: string): Promise<string | null> {
    location.assign(authorizeUrl); // navigates away; the page unloads
    return new Promise<string | null>(() => {}); // never resolves — code arrives on reload
  }

  codeFromReturn(): string | null {
    return new URL(location.href).searchParams.get("code");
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

  async authorize(authorizeUrl: string): Promise<string | null> {
    const redirect = await webext().identity.launchWebAuthFlow({ url: authorizeUrl, interactive: true });
    return new URL(redirect).searchParams.get("code");
  }

  codeFromReturn(): string | null {
    return null;
  }

  clearReturn(): void {
    /* nothing to clear — the popup handled the return out of band */
  }
}
