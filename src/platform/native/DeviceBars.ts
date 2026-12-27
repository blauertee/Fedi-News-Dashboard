import { capacitor } from "./capacitor.js";
import { createLogger } from "../../util/log.js";

const log = createLogger("device-bars");

/**
 * The phone's own bars, which the page is drawn under: the status bar and the gesture bar.
 * A capability like the others, chosen in `Bootstrap`; null where a browser is around the page.
 */
export interface DeviceBars {
  /** Off while a video has the whole screen; a swipe from the edge still brings them for a moment. */
  hide(hidden: boolean): void;
}

export class NativeDeviceBars implements DeviceBars {
  constructor() {
    this.follow();
  }

  hide(hidden: boolean): void {
    const { SystemBars } = capacitor().Plugins;
    void (hidden ? SystemBars.hide({}) : SystemBars.show({})).catch((err) => log.debug("the bars stay as they are", String(err)));
  }

  /**
   * Clock and symbols stand on the page's own background, so they go by the page's colours.
   * Android would go by the phone's setting: with the page dark on a light phone they were
   * dark on dark.
   */
  private follow(): void {
    const root = document.documentElement;
    const system = window.matchMedia("(prefers-color-scheme: dark)");
    const sync = (): void => {
      const theme = root.dataset["theme"];
      const isDark = theme === undefined ? system.matches : theme === "dark";
      void capacitor()
        .Plugins.SystemBars.setStyle({ style: isDark ? "DARK" : "LIGHT" })
        .catch((err) => log.debug("couldn't colour the bars", String(err)));
    };
    new MutationObserver(sync).observe(root, { attributes: true, attributeFilter: ["data-theme"] });
    system.addEventListener("change", sync);
    sync();
  }
}
