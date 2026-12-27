import { capacitor } from "../native/capacitor.js";

/**
 * The phone's Back — key or gesture. In a browser Back is the browser's and goes through its
 * history, which the page takes part in (`ui/overlays`, `ui/FrontPage`). In the Android app
 * nobody else does anything about it: left to itself Capacitor steps back in the WebView's
 * history, whatever that holds, and at its beginning does nothing at all, so that Back would
 * never leave the app.
 */
export interface BackKey {
  /** `press` closes or goes back whatever there is, and says whether there was anything; if not, the app is left. */
  onPress(press: () => boolean): void;
}

export class NativeBackKey implements BackKey {
  onPress(press: () => boolean): void {
    const { App } = capacitor().Plugins;
    App.addListener("backButton", () => {
      // To the background rather than closed: come back to, the page stands as it was.
      if (!press()) void App.minimizeApp();
    });
  }
}

/** Try these in order; the first that has something to close or to go back to is the answer to the press. */
export function firstThatApplies(steps: readonly (() => boolean)[]): boolean {
  return steps.some((step) => step());
}
