import { capacitor } from "../native/capacitor.js";
import { httpUrl } from "../../util/url.js";

/**
 * Opening an article is the v1 reader (README "Reader (v1): open in new tab"),
 * and it is the one place the app leaves itself — so it is a seam like the
 * others, not a bare `window.open`.
 *
 * It has to be. In a Capacitor WebView `window.open` / `target="_blank"` either
 * does nothing or navigates the WebView itself, which tears down the running
 * app and loses the wall. Android needs a Custom Tab instead, which is exactly
 * what the README anticipates for the mobile reader.
 */
export interface Opener {
  /**
   * Open `url` outside the app, without disturbing the current view. The URLs
   * come from posts, so anything but http(s) (`javascript:`, …) is ignored.
   */
  open(url: string): void;
  /**
   * Open a story that is an **article**: in the browser's reader view where the
   * target has one and the person wants it (`ReaderOpener`), else like `open`.
   */
  openArticle(url: string): void;
  /**
   * Go to one of the start page's own shortcuts. In a browser that means *this*
   * tab, as on every start page: the page has done its job, no second tab is
   * left behind, and Back returns to it. On Android the page is the app and
   * must stay, so there it opens on top like everything else.
   */
  openHere(url: string): void;
}

/** Dev page, standalone and extension: a real new browser tab. */
export class WebOpener implements Opener {
  open(url: string): void {
    const href = httpUrl(url);
    if (href) window.open(href, "_blank", "noopener");
  }

  openArticle(url: string): void {
    this.open(url);
  }

  openHere(url: string): void {
    const href = httpUrl(url);
    if (href) location.assign(href);
  }
}

/** Android: a Chrome Custom Tab layered over the app, which stays alive behind it. */
export class CapacitorBrowserOpener implements Opener {
  open(url: string): void {
    const href = httpUrl(url);
    if (href) void capacitor().Plugins.Browser.open({ url: href });
  }

  openArticle(url: string): void {
    this.open(url);
  }

  openHere(url: string): void {
    this.open(url);
  }
}
