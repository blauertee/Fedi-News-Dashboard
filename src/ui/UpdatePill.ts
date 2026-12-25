import { getStrings, plural } from "../lang/Strings.js";
import { el } from "./dom.js";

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
    this.element = el("div", "update-pill");
    this.element.hidden = true;
    const apply = el("button", "update-pill__apply");
    apply.type = "button";
    const arrow = el("span", "update-pill__arrow", "↑");
    arrow.setAttribute("aria-hidden", "true");
    this.label = el("span", "update-pill__label");
    this.label.setAttribute("aria-live", "polite");
    apply.append(arrow, this.label);
    const dismiss = el("button", "update-pill__dismiss", "×");
    dismiss.type = "button";
    dismiss.setAttribute("aria-label", s.dismiss);
    dismiss.title = s.dismiss;
    this.element.append(apply, dismiss);
    bar.appendChild(this.element);

    apply.addEventListener("click", () => {
      this.hide();
      opts.onApply();
    });
    dismiss.addEventListener("click", () => this.hide());
  }

  /** Show (or update) the pill: `newCount` new stories, or 0 for "updated". */
  show(newCount: number): void {
    const s = getStrings().updates;
    this.label.textContent = newCount > 0 ? plural(s.newStories, newCount) : s.reordered;
    this.element.hidden = false;
  }

  hide(): void {
    this.element.hidden = true;
  }

  get visible(): boolean {
    return !this.element.hidden;
  }
}
