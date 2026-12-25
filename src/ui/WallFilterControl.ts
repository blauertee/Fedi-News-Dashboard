import { getStrings } from "../lang/Strings.js";
import { WALL_FILTERS, type WallFilter } from "./wallLogic.js";
import { el } from "./dom.js";

/**
 * The All / Articles / Videos switch in the header: three toggle buttons, one
 * pressed. Picking one calls `onChange`; the Dashboard applies it to the wall
 * it already holds (no fetch) and the App remembers it on this device.
 */
export class WallFilterControl {
  private readonly element: HTMLElement;
  private readonly buttons = new Map<WallFilter, HTMLButtonElement>();

  constructor(
    bar: HTMLElement,
    private current: WallFilter,
    private readonly onChange: (filter: WallFilter) => void,
  ) {
    const s = getStrings().wallFilter;
    this.element = el("div", "wall-filter");
    this.element.setAttribute("role", "group");
    this.element.setAttribute("aria-label", s.label);
    for (const filter of WALL_FILTERS) {
      const button = el("button", "wall-filter__option", s[filter]);
      button.type = "button";
      button.dataset["filter"] = filter;
      button.addEventListener("click", () => this.pick(filter));
      this.buttons.set(filter, button);
      this.element.appendChild(button);
    }
    // Right after the title: the switch belongs to the wall, not to the status.
    const title = bar.querySelector(".app__title");
    if (title) title.after(this.element);
    else bar.prepend(this.element);
    this.render();
  }

  /** The filter in effect. */
  get value(): WallFilter {
    return this.current;
  }

  /** Reflect a change made elsewhere (e.g. the empty state's "Show everything"). */
  set(filter: WallFilter): void {
    this.current = filter;
    this.render();
  }

  private pick(filter: WallFilter): void {
    if (filter === this.current) return;
    this.current = filter;
    this.render();
    this.onChange(filter);
  }

  private render(): void {
    for (const [filter, button] of this.buttons) {
      button.setAttribute("aria-pressed", String(filter === this.current));
    }
  }
}
