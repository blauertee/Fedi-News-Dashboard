import { getConfig } from "../config/Config.js";
import { getStrings } from "../lang/Strings.js";
import { button, el } from "./dom.js";

/**
 * The answer to an action: one line at the bottom, for a few seconds, with Undo
 * where there is something to undo. It lives outside the page's container, so it
 * is placed by the window.
 */
export class Toast {
  private readonly element = el("div", "toast");
  private readonly text = el("p", "");
  private readonly undo: HTMLButtonElement;
  private back: (() => void) | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    this.element.setAttribute("role", "status");
    this.element.hidden = true;
    this.undo = button("btn btn--text", getStrings().story.undo, () => {
      const back = this.back;
      this.hide();
      back?.();
    });
    this.element.append(this.text, this.undo);
    document.body.append(this.element);
  }

  show(text: string, undo: (() => void) | null = null): void {
    this.text.textContent = text;
    this.back = undo;
    this.undo.hidden = undo === null;
    this.element.hidden = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      // Not away from under somebody about to press Undo.
      if (this.element.contains(document.activeElement)) this.undo.addEventListener("blur", () => this.hide(), { once: true });
      else this.hide();
    }, getConfig().ui.story.toastMs);
  }

  hide(): void {
    this.element.hidden = true;
    this.back = null;
  }
}
