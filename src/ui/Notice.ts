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
  /** What is technically wrong and the button that fixes it, behind "What you can do". */
  helper?: { text: string; action: NoticeAction | null };
  /** A passing remark: one quiet line, gone with the next step. */
  line?: boolean;
  /** It is on the page now. */
  onShown?(): void;
}

/** What a notice is about, most important first; only the first there is, is shown. */
const KINDS = ["trouble", "pictures", "past", "stale", "region", "note", "tag", "readOn", "few"] as const;
export type NoticeKind = (typeof KINDS)[number];

/** When a message may appear: at once, or when the page changes anyway. */
export type NoticeTiming = "now" | "later";

/**
 * The one place for messages, between the bar and the stories. Never takes the
 * focus. What the user is looking at must not move, so a message that comes by
 * itself waits for the next view (`later`), and one that is over leaves its room
 * behind until then.
 */
export class NoticeSlot {
  readonly element = el("div", "notices wrap");
  private readonly notices = new Map<NoticeKind, Notice>();
  /** Those that wait for the next view: another one's being due doesn't bring them along. */
  private readonly waiting = new Set<NoticeKind>();
  private shown = "";
  private shownKind: NoticeKind | null = null;
  private simple = false;

  constructor() {
    this.element.setAttribute("role", "status");
  }

  /** What is said right now. */
  get current(): NoticeKind | null {
    return this.element.classList.contains("notices--gone") ? null : this.shownKind;
  }

  /** In simple mode the technical part waits behind "What you can do"; else it is said straight away. */
  setSimple(simple: boolean): void {
    this.simple = simple;
  }

  set(kind: NoticeKind, notice: Notice | null, timing: NoticeTiming = "now"): void {
    if (notice) this.notices.set(kind, notice);
    else this.notices.delete(kind);
    if (timing === "now" || !notice) this.waiting.delete(kind);
    else if (kind !== this.shownKind) this.waiting.add(kind);
    if (timing === "now") return this.draw();
    // If what stands there is over: keep the room, not the words — whatever else there is to say.
    this.element.classList.toggle("notices--gone", this.shownKind !== null && !this.notices.has(this.shownKind));
  }

  /** The next step: what was only said in passing, and has been seen, is over. */
  clearPassing(): void {
    this.notices.delete("note");
    this.notices.delete("readOn");
    if (this.shownKind === "tag" || this.shownKind === "few") this.notices.delete(this.shownKind);
    this.draw();
  }

  /** The page changes anyway: show what there is to say. */
  settle(): void {
    this.waiting.clear();
    this.draw();
  }

  private draw(): void {
    this.element.classList.remove("notices--gone");
    this.shownKind = KINDS.find((k) => this.notices.has(k) && !this.waiting.has(k)) ?? null;
    const first = this.shownKind ? this.notices.get(this.shownKind) : undefined;
    // The same message again must not be read out again, nor close what is open.
    const key = first ? JSON.stringify([first.text, first.action?.label, first.helper?.text, first.helper?.action?.label, this.simple]) : "";
    if (key === this.shown) return;
    this.shown = key;
    this.element.replaceChildren(...(first ? [draw(first, this.simple)] : []));
    first?.onShown?.();
  }
}

function draw(n: Notice, simple: boolean): HTMLElement {
  const box = el("div", `notice on-fill${n.line ? " notice--line" : ""}`);
  const text = el("div", "notice__text");
  text.append(el("p", "", n.text));
  box.append(text);
  if (n.action) box.append(button("btn btn--text notice__action", n.action.label, () => n.action!.onClick()));
  if (n.helper) {
    const more = el("div", "notice__helper");
    more.hidden = simple;
    more.append(el("p", "", n.helper.text));
    const { action } = n.helper;
    if (action) more.append(button("btn btn--soft notice__fix", action.label, () => action.onClick()));
    const toggle = button("act notice__toggle", "", () => {
      more.hidden = !more.hidden;
      toggle.setAttribute("aria-expanded", String(!more.hidden));
    });
    toggle.setAttribute("aria-expanded", "false");
    toggle.append(getStrings().notice.whatToDo, icon("down", true));
    if (simple) box.append(toggle);
    box.append(more);
  }
  return box;
}
