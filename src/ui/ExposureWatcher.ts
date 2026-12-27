import { getConfig } from "../config/Config.js";

/**
 * Notices which stories were really looked at: at least `visibleShare` of the
 * story on screen for `dwellMs`, in a tab that is being shown. A new tab opened
 * on the way to somewhere else, a story further down than anybody scrolled, or one in
 * a view nobody opened (it isn't displayed then) is no exposure
 * (docs/HASHTAG-FOLLOW.md §1).
 *
 * It watches the story elements inside `container` (`.story[data-url]`, `ui/StoryCard`).
 * Purely passive — no listeners on the elements, nothing changed, no network — and it
 * tells each story once.
 */
export class ExposureWatcher {
  private readonly visible: IntersectionObserver;
  private readonly changes: MutationObserver;
  private readonly timers = new Map<Element, ReturnType<typeof setTimeout>>();
  private readonly onScreen = new Set<Element>();
  private readonly watched = new Set<Element>();
  private readonly seen = new Set<string>();
  private readonly onVisibility = (): void => {
    if (document.hidden) for (const el of [...this.timers.keys()]) this.cancel(el);
    else for (const el of this.onScreen) this.arm(el);
  };

  constructor(
    private readonly container: HTMLElement,
    private readonly onShown: (url: string) => void,
  ) {
    const { visibleShare } = getConfig().hashtagFollow.evidence;
    this.visible = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting && e.intersectionRatio >= visibleShare) {
            this.onScreen.add(e.target);
            this.arm(e.target);
          } else {
            this.onScreen.delete(e.target);
            this.cancel(e.target);
          }
        }
      },
      { threshold: visibleShare },
    );
    this.changes = new MutationObserver(() => this.observeAll());
    // Views are added whole, and a new edition replaces them; the rest of a section comes later, inside its view.
    this.changes.observe(container, { childList: true, subtree: true });
    document.addEventListener("visibilitychange", this.onVisibility);
    this.observeAll();
  }

  stop(): void {
    this.visible.disconnect();
    this.changes.disconnect();
    document.removeEventListener("visibilitychange", this.onVisibility);
    for (const el of [...this.timers.keys()]) this.cancel(el);
  }

  private observeAll(): void {
    for (const el of this.watched) {
      if (el.isConnected) continue;
      this.watched.delete(el);
      this.onScreen.delete(el);
      this.cancel(el);
      this.visible.unobserve(el);
    }
    for (const el of this.container.querySelectorAll(".story[data-url]")) {
      if (this.watched.has(el)) continue;
      this.watched.add(el);
      this.visible.observe(el);
    }
  }

  private arm(el: Element): void {
    const url = (el as HTMLElement).dataset["url"];
    if (!url || this.seen.has(url) || this.timers.has(el) || document.hidden) return;
    this.timers.set(
      el,
      setTimeout(() => {
        this.timers.delete(el);
        this.seen.add(url);
        this.onShown(url);
      }, getConfig().hashtagFollow.evidence.dwellMs),
    );
  }

  private cancel(el: Element): void {
    clearTimeout(this.timers.get(el));
    this.timers.delete(el);
  }
}
