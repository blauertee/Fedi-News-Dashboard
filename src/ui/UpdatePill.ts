import { getStrings, format } from "../lang/Strings.js";
import { escapeHtml } from "../util/url.js";

export interface UpdatePillOptions {
  /** Scroll to the top and bring the wall up to date. */
  onApply: () => void;
}

/**
 * The single "there's something newer" prompt — "3 new stories ↑", or
 * "Stories updated — show the latest ↑" when the order merely drifted or holds
 * aged-out stories. It hangs just below the app bar, never takes focus and never
 * moves anything by itself: the wall only changes when the user taps it (or, by
 * the Dashboard's rule, while nobody is reading). Replaces the old
 * "wall order is out of date" banner, so there is exactly one such mechanism.
 */
export class UpdatePill {
  private readonly element: HTMLElement;
  private readonly label: HTMLElement;

  constructor(bar: HTMLElement, opts: UpdatePillOptions) {
    const s = getStrings().updates;
    this.element = document.createElement("div");
    this.element.className = "update-pill";
    this.element.hidden = true;
    this.element.innerHTML = `
      <button type="button" class="update-pill__apply">
        <span class="update-pill__arrow" aria-hidden="true">↑</span>
        <span class="update-pill__label" aria-live="polite"></span>
      </button>
      <button type="button" class="update-pill__dismiss" aria-label="${escapeHtml(s.dismiss)}" title="${escapeHtml(s.dismiss)}">×</button>`;
    this.label = this.element.querySelector<HTMLElement>(".update-pill__label")!;
    bar.appendChild(this.element);

    this.element.querySelector(".update-pill__apply")?.addEventListener("click", () => {
      this.hide();
      opts.onApply();
    });
    this.element.querySelector(".update-pill__dismiss")?.addEventListener("click", () => this.hide());
  }

  /** Show (or update) the pill: `newCount` new stories, or 0 for "updated". */
  show(newCount: number): void {
    const s = getStrings().updates;
    this.label.textContent =
      newCount === 1 ? s.newOne : newCount > 1 ? format(s.newMany, { count: newCount }) : s.reordered;
    this.element.hidden = false;
  }

  hide(): void {
    this.element.hidden = true;
  }

  get visible(): boolean {
    return !this.element.hidden;
  }
}
