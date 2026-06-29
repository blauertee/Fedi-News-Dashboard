import { getConfig } from "../config/Config.js";

/** A fixed screenful of placeholder tiles for the skeleton first paint. */
export class Skeleton {
  static fill(container: HTMLElement, count = getConfig().ui.skeleton.placeholderCount): void {
    container.innerHTML = "";
    for (let i = 0; i < count; i++) {
      const placeholder = document.createElement("div");
      placeholder.className = "tile tile--skeleton";
      container.appendChild(placeholder);
    }
  }
}
