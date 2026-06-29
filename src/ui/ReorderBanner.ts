import { getStrings } from "../lang/Strings.js";
import { escapeHtml } from "../util/url.js";

export interface ReorderBannerOptions {
  onReorder: () => void;
  onDismiss: () => void;
}

/**
 * A small, non-blocking banner that asks whether to reorder the wall once its
 * on-screen order has drifted far from ranked order (or holds stale tiles). It
 * floats below the app bar and never steals focus — the user can keep reading
 * and act when they like. Owns its own DOM; reuses the app's `.btn` styling.
 */
export class ReorderBanner {
  private readonly element: HTMLElement;

  constructor(root: HTMLElement, opts: ReorderBannerOptions) {
    const s = getStrings().reorder;
    this.element = document.createElement("div");
    this.element.className = "reorder-banner";
    this.element.setAttribute("role", "status");
    this.element.hidden = true;
    this.element.innerHTML = `
      <span class="reorder-banner__text">${escapeHtml(s.message)}</span>
      <div class="reorder-banner__actions">
        <button type="button" class="btn reorder-banner__dismiss">${escapeHtml(s.dismiss)}</button>
        <button type="button" class="btn reorder-banner__reorder">${escapeHtml(s.reorder)}</button>
      </div>`;
    root.appendChild(this.element);

    this.element
      .querySelector<HTMLButtonElement>(".reorder-banner__reorder")
      ?.addEventListener("click", () => {
        this.hide();
        opts.onReorder();
      });
    this.element
      .querySelector<HTMLButtonElement>(".reorder-banner__dismiss")
      ?.addEventListener("click", () => {
        this.hide();
        opts.onDismiss();
      });
  }

  show(): void {
    this.element.hidden = false;
  }

  hide(): void {
    this.element.hidden = true;
  }
}
