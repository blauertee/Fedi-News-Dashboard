import { getStrings } from "../lang/Strings.js";
import { button, closeOnBackdrop, el } from "./dom.js";
import { icon } from "./icons.js";

export interface DialogParts {
  dialog: HTMLDialogElement;
  /** Where the content goes; it scrolls, title and "Close" stay. */
  body: HTMLElement;
}

/**
 * The one window the page's dialogs are made of: a title, a labelled "Close",
 * a scrolling body. Esc and a click beside it close it too.
 */
export function createDialog(root: HTMLElement, id: string, title: string, size: "s" | "m" | "l" = "m"): DialogParts {
  const dialog = el("dialog", `dlg${size === "m" ? "" : ` dlg--${size}`}`);
  dialog.id = id;
  const heading = el("h2", "dlg__title", title);
  heading.id = `${id}-title`;
  dialog.setAttribute("aria-labelledby", heading.id);
  const head = el("div", "dlg__head");
  const close = button("act dlg__close", "", () => dialog.close());
  close.append(icon("close"), getStrings().settings.close);
  head.append(heading, close);
  const body = el("div", "dlg__body");
  dialog.append(head, body);
  closeOnBackdrop(dialog);
  root.append(dialog);
  return { dialog, body };
}
