import { getStrings, format } from "../lang/Strings.js";
import { escapeHtml } from "../util/url.js";
import { showOverlay } from "./overlays.js";

export interface LogoutDialogOptions {
  instance: string;
  /** Log out; `keepProfile` = keep interests, hidden websites and settings on this device. */
  onConfirm: (keepProfile: boolean) => void;
}

/**
 * Confirms logging out and asks what happens to the learned profile. Kept by
 * default ("keep my interests … on this device", the common case: the same
 * person signs back in); unticked, everything is wiped — the right call when
 * the device is handed to someone else.
 */
export class LogoutDialog {
  private readonly dialog: HTMLDialogElement;

  constructor(root: HTMLElement, opts: LogoutDialogOptions) {
    const s = getStrings().logout;
    this.dialog = document.createElement("dialog");
    this.dialog.className = "confirm logout-dialog";
    this.dialog.innerHTML = `
      <form method="dialog" class="settings">
        <h2 class="settings__title">${escapeHtml(s.title)}</h2>
        <p class="settings__hint">${escapeHtml(format(s.body, { instance: opts.instance }))}</p>
        <label class="logout__keep">
          <input type="checkbox" id="logout-keep" checked />
          <span>${escapeHtml(s.keep)}</span>
        </label>
        <p class="settings__hint">${escapeHtml(s.keepHint)}</p>
        <div class="settings__actions">
          <button type="submit" class="btn btn--soft" value="cancel">${escapeHtml(s.cancel)}</button>
          <button type="submit" class="btn btn--soft settings__logout" value="logout" id="logout-confirm">${escapeHtml(s.confirm)}</button>
        </div>
      </form>`;
    root.appendChild(this.dialog);
    this.dialog.addEventListener("close", () => {
      if (this.dialog.returnValue !== "logout") return;
      const keep = this.dialog.querySelector<HTMLInputElement>("#logout-keep")?.checked ?? true;
      opts.onConfirm(keep);
    });
  }

  open(): void {
    this.dialog.returnValue = "";
    const keep = this.dialog.querySelector<HTMLInputElement>("#logout-keep");
    if (keep) keep.checked = true;
    showOverlay(this.dialog);
  }
}
