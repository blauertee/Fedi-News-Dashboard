import { getStrings } from "../lang/Strings.js";
import { getConfig } from "../config/Config.js";
import type { FooterState } from "./wallLogic.js";

export interface WallFooterOptions {
  /** Reveal the next batch from the reserve (no network). */
  onShowMore: () => void;
  /** Fetch older stories (network; always an explicit click). */
  onLoadOlder: () => void;
  /** Whether reaching the end may reveal the next batch by itself right now. */
  canAutoReveal: () => boolean;
}

/**
 * The end of the wall: "Show more stories" while the reserve holds anything
 * (also revealed automatically as the end nears the viewport, up to
 * `ui.wall.autoRevealLimit` tiles), then "Load older stories", a loading line
 * while that runs, and a plain "all caught up" once the timeline has nothing
 * older. A note line under the button carries a load-older failure or "nothing
 * found in that stretch". Sits after the grid (never inside it), so the tile
 * slots are untouched.
 */
export class WallFooter {
  private readonly element: HTMLElement;
  private readonly button: HTMLButtonElement;
  private readonly note: HTMLElement;
  private state: FooterState = "hidden";
  private observer: IntersectionObserver | null = null;

  constructor(wall: HTMLElement, private readonly opts: WallFooterOptions) {
    this.element = document.createElement("div");
    this.element.className = "wall-footer";
    this.element.hidden = true;
    this.element.innerHTML = `
      <button type="button" class="btn wall-footer__button"></button>
      <p class="wall-footer__note" role="status" aria-live="polite"></p>`;
    this.button = this.element.querySelector<HTMLButtonElement>(".wall-footer__button")!;
    this.note = this.element.querySelector<HTMLElement>(".wall-footer__note")!;
    wall.after(this.element);

    this.button.addEventListener("click", () => {
      if (this.state === "showMore") this.opts.onShowMore();
      else if (this.state === "loadOlder") this.opts.onLoadOlder();
    });

    const { autoReveal, autoRevealMarginPx } = getConfig().ui.wall;
    if (autoReveal && typeof IntersectionObserver === "function") {
      this.observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((e) => e.isIntersecting) && this.opts.canAutoReveal()) {
            this.opts.onShowMore();
          }
        },
        { rootMargin: `0px 0px ${autoRevealMarginPx}px 0px` },
      );
      this.observer.observe(this.element);
    }
  }

  /** Render a state; `note` is an optional message under the control. */
  render(state: FooterState, note = ""): void {
    const s = getStrings().wallFooter;
    const changed = state !== this.state;
    this.state = state;
    this.element.hidden = state === "hidden";
    this.element.dataset["state"] = state;
    this.button.hidden = state === "end";
    this.button.disabled = state === "loadingOlder";
    this.button.setAttribute("aria-busy", String(state === "loadingOlder"));
    this.button.textContent =
      state === "loadOlder" ? s.loadOlder : state === "loadingOlder" ? s.loadingOlder : s.showMore;
    this.note.textContent = state === "end" ? s.end : note;
    // Re-arm the observer so a footer that is *still* on screen after a reveal
    // (a tall viewport) gets a fresh intersection callback.
    if (changed && this.observer && state === "showMore") {
      this.observer.unobserve(this.element);
      this.observer.observe(this.element);
    }
  }
}
