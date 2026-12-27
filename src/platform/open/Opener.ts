import { capacitor } from "../native/capacitor.js";
import { httpUrl } from "../../util/url.js";
import { createLogger } from "../../util/log.js";

const log = createLogger("opener");

/**
 * Opening an article is the one place the app leaves itself — so it is a seam like the
 * others, not a bare `window.open`.
 *
 * It has to be. In a Capacitor WebView `window.open` / `target="_blank"` either
 * does nothing or navigates the WebView itself, which tears down the running
 * app and loses the page. Android needs a Custom Tab instead.
 */
export interface Opener {
  /**
   * Open `url` outside the app, without disturbing the current view. The URLs
   * come from posts, so anything but http(s) (`javascript:`, …) is ignored.
   */
  open(url: string): void;
  /**
   * Open a story that is an **article**: in a reader view where the target has one and
   * the person wants it — the browser's own (`ReaderOpener`) or the app's
   * (`InAppReaderOpener`) —, else like `open`. `about`: what the page knows of it already.
   */
  openArticle(url: string, about?: ArticleHint): void;
}

/** What is known of an article before its page is read. */
export interface ArticleHint {
  /** For subscribers: there is no point in fetching it. */
  paywalled?: boolean;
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
}

/** Android: a Chrome Custom Tab layered over the app, which stays alive behind it. */
export class CapacitorBrowserOpener implements Opener {
  open(url: string): void {
    const href = httpUrl(url);
    // Refused where there is no browser at all.
    if (href) capacitor().Plugins.Browser.open({ url: href }).catch((err) => log.warn("couldn't open the browser", String(err)));
  }

  openArticle(url: string): void {
    this.open(url);
  }
}
