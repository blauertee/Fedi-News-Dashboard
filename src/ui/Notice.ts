import { getStrings } from "../lang/Strings.js";
import { button, el } from "./dom.js";
import { icon } from "./icons.js";

export interface NoticeAction {
  label: string;
  onClick(): void;
}

export interface Notice {
  text: string;
  action?: NoticeAction;
  /** What is technically wrong and the button that fixes it, behind "For the helper". */
  helper?: { text: string; action: NoticeAction | null };
  /** A passing remark: one quiet line, gone with the next step. */
  line?: boolean;
}

/** What a notice is about, most important first; only the first there is, is shown. */
const KINDS = ["past", "trouble", "stale", "note"] as const;
export type NoticeKind = (typeof KINDS)[number];

/**
 * The one place for messages, between the bar and the stories. Never takes the
 * focus — and never moves a story: a message that comes while the page stands still
 * (the connection is lost, the sign-in is refused) lies at the lower edge of the
 * window until the page is drawn or turned to another view, and one that is over
 * by then leaves its room behind until that happens.
 */
export class NoticeSlot {
  readonly element = el("div", "notices wrap");
  private readonly notices = new Map<NoticeKind, Notice>();
  private shown = "";

  constructor() {
    this.element.setAttribute("role", "status");
  }

  /** It lies over the page now: `element` belongs behind everything else. */
  get isOver(): boolean {
    return this.element.classList.contains("notices--over");
  }

  /** `still`: the user is looking at the page and did nothing to change it. */
  set(kind: NoticeKind, notice: Notice | null, still = false): void {
    if (notice) this.notices.set(kind, notice);
    else this.notices.delete(kind);
    const first = KINDS.map((k) => this.notices.get(k)).find((n) => n !== undefined);
    // The same message again must not be read out again, nor close what is open.
    const key = first ? JSON.stringify([first.text, first.action?.label, first.helper?.text, first.helper?.action?.label]) : "";
    if (key === this.shown) return;
    const { classList, childElementCount } = this.element;
    this.shown = key;
    if (!first && still && !this.isOver) {
      classList.add("notices--gone");
      return;
    }
    if (first && still && childElementCount === 0) classList.add("notices--over");
    classList.remove("notices--gone");
    this.element.replaceChildren(...(first ? [draw(first)] : []));
  }

  /** The page changes anyway: messages take their place above the stories, or give it up. */
  settle(): void {
    const { classList } = this.element;
    classList.remove("notices--over");
    if (!classList.contains("notices--gone")) return;
    classList.remove("notices--gone");
    this.element.replaceChildren();
  }
}

function draw(n: Notice): HTMLElement {
  const box = el("div", `notice on-fill${n.line ? " notice--line" : ""}`);
  const text = el("div", "notice__text");
  text.append(el("p", "", n.text));
  box.append(text);
  if (n.action) box.append(button("btn btn--text notice__action", n.action.label, () => n.action!.onClick()));
  if (n.helper) {
    const more = el("div", "notice__helper");
    more.hidden = true;
    more.append(el("p", "", n.helper.text));
    const { action } = n.helper;
    if (action) more.append(button("btn btn--soft notice__fix", action.label, () => action.onClick()));
    const toggle = button("act notice__toggle", "", () => {
      more.hidden = !more.hidden;
      toggle.setAttribute("aria-expanded", String(!more.hidden));
    });
    toggle.setAttribute("aria-expanded", "false");
    toggle.append(getStrings().notice.forHelper, icon("down", true));
    box.append(toggle, more);
  }
  return box;
}
