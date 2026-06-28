import { createLogger } from "../util/log.js";

const log = createLogger("settings-ui");

export interface SettingsDialogOptions {
  /** Current minimum timeline coverage, in hours. */
  minHours: number;
  onChangeMinHours: (hours: number) => void;
  onLogout: () => void;
}

/**
 * Settings modal (`<dialog>`). Owns its own DOM (no separate HTML file); opened
 * from the header Settings button. Holds the feed coverage setting and the
 * logout action.
 */
export class SettingsDialog {
  private readonly dialog: HTMLDialogElement;

  constructor(root: HTMLElement, private readonly opts: SettingsDialogOptions) {
    this.dialog = document.createElement("dialog");
    this.dialog.className = "settings-dialog";
    this.dialog.innerHTML = `
      <form method="dialog" class="settings">
        <h2 class="settings__title">Settings</h2>
        <label class="settings__field">
          <span class="settings__label">Minimum timeline coverage (hours)</span>
          <input
            id="settings-min-hours"
            class="settings__input"
            type="number"
            min="0"
            step="1"
            value="${opts.minHours}"
          />
        </label>
        <p class="settings__hint">
          Load enough of your timeline that the tiles span at least this many
          hours. Applies on the next refresh.
        </p>
        <div class="settings__actions">
          <button type="button" class="btn settings__logout" id="settings-logout">Log out</button>
          <button type="submit" class="btn">Done</button>
        </div>
      </form>`;
    root.appendChild(this.dialog);

    const input = this.dialog.querySelector<HTMLInputElement>("#settings-min-hours");
    input?.addEventListener("change", () => {
      const hours = Math.max(0, Number(input.value) || 0);
      log.info("min coverage changed", { hours });
      this.opts.onChangeMinHours(hours);
    });
    this.dialog
      .querySelector<HTMLButtonElement>("#settings-logout")
      ?.addEventListener("click", () => this.opts.onLogout());
  }

  open(): void {
    this.dialog.showModal();
  }
}
