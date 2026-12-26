import { getStrings, format } from "../lang/Strings.js";
import { button, el } from "./dom.js";
import { createDialog, type DialogParts } from "./dialog.js";
import { showOverlay } from "./overlays.js";

export interface LogoutDialogOptions {
  instance: string;
  /** Log out; `keepProfile` = keep interests, hidden websites and settings on this device. */
  onConfirm: (keepProfile: boolean) => void;
}

/**
 * Confirms logging out and asks one question: what happens to the learned
 * profile. Kept by default (the common case: the same person signs back in);
 * deleted, everything goes — right when somebody else will use the device.
 */
export class LogoutDialog {
  private readonly parts: DialogParts;
  private readonly cancel: HTMLButtonElement;
  private readonly keep: HTMLInputElement;

  constructor(root: HTMLElement, opts: LogoutDialogOptions) {
    const s = getStrings().logout;
    this.cancel = button("btn btn--soft", s.cancel, () => this.parts.dialog.close());
    const confirm = button("btn btn--alert", s.confirm, () => {
      this.parts.dialog.close();
      opts.onConfirm(this.keep.checked);
    });
    confirm.id = "logout-confirm";
    this.parts = createDialog(root, "logout-dialog", s.title, { question: true, foot: [this.cancel, confirm] });
    const answers = el("fieldset", "pickone");
    answers.append(el("legend", "group__label", s.question));
    this.keep = answer("logout-keep", s.keep, s.keepHint, answers);
    answer("logout-delete", s.delete, s.deleteHint, answers);
    this.parts.body.append(el("p", "", format(s.body, { instance: opts.instance })), answers);
  }

  open(): void {
    this.keep.checked = true;
    showOverlay(this.parts.dialog);
    this.cancel.focus(); // the safe choice is the default
  }
}

function answer(id: string, label: string, hint: string, list: HTMLElement): HTMLInputElement {
  const input = el("input", "dot");
  input.type = "radio";
  input.name = "logout-profile";
  input.id = id;
  const row = el("label", "");
  row.append(input, el("span", "", label), el("small", "", hint));
  list.append(row);
  return input;
}
