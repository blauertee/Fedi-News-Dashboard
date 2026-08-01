import { capacitor } from "../native/capacitor.js";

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
  /** Open `url` outside the app, without disturbing the current view. */
  open(url: string): void;
}

/** Dev page, standalone and extension: a real new browser tab. */
export class WebOpener implements Opener {
  open(url: string): void {
    window.open(url, "_blank", "noopener");
  }
}

/** Android: a Chrome Custom Tab layered over the app, which stays alive behind it. */
export class CapacitorBrowserOpener implements Opener {
  open(url: string): void {
    void capacitor().Plugins.Browser.open({ url });
  }
}
