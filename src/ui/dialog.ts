import { getStrings } from "../lang/Strings.js";
import { button, closeOnBackdrop, el } from "./dom.js";
import { icon } from "./icons.js";

export interface DialogParts {
  dialog: HTMLDialogElement;
  heading: HTMLHeadingElement;
  /** Where the content goes; it scrolls, title and foot stay. */
  body: HTMLElement;
  /** Holds `DialogOptions.foot`. */
  foot: HTMLElement;
}

export interface DialogOptions {
  /** 32, 38, 50 or 62 rem wide. */
  size?: "s" | "m" | "l" | "xl";
  /** Keeps one height, so that changing its content doesn't make it jump. */
  tall?: boolean;
  /** Buttons below the content: what the window is for. */
  foot?: HTMLElement[];
  /** A question: answered with a button in the foot, so no "Close", and a click beside it does nothing. */
  question?: boolean;
}

/**
 * The one window the page's dialogs are made of: a title, a labelled "Close",
 * a scrolling body. Esc closes it, and so does a click beside it.
 */
export function createDialog(root: HTMLElement, id: string, title: string, opts: DialogOptions = {}): DialogParts {
  const { size = "m", tall = false, foot: buttons = [], question = false } = opts;
  const dialog = el("dialog", `dlg${size === "m" ? "" : ` dlg--${size}`}${tall ? " dlg--tall" : ""}`);
  dialog.id = id;
  const heading = el("h2", "dlg__title", title);
  heading.id = `${id}-title`;
  dialog.setAttribute("aria-labelledby", heading.id);
  const head = el("div", "dlg__head");
  head.append(heading);
  if (!question) {
    const close = button("act dlg__close", "", () => dialog.close());
    close.append(icon("close"), el("span", "", getStrings().settings.close));
    head.append(close);
    closeOnBackdrop(dialog);
  }
  const body = el("div", "dlg__body");
  const foot = el("div", "dlg__foot");
  foot.hidden = buttons.length === 0;
  foot.append(...buttons);
  dialog.append(head, body, foot);
  root.append(dialog);
  return { dialog, heading, body, foot };
}
