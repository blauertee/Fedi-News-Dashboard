import type { FeedSource, MastodonList } from "../mastodon/MastodonApi.js";
import { escapeHtml } from "../util/url.js";
import { createLogger } from "../util/log.js";

const log = createLogger("settings-ui");

export interface SettingsDialogOptions {
  /** Current minimum timeline coverage, in hours. */
  minHours: number;
  /** First-paint threshold, as a percentage (0–100). */
  firstPaintPercent: number;
  /** Reconcile-tick interval, in seconds. */
  reconcileSeconds: number;
  /** The currently selected feed source. */
  feedSource: FeedSource;
  /** The user's lists, offered as alternative feed sources. */
  lists: MastodonList[];
  onChangeMinHours: (hours: number) => void;
  onChangeFirstPaintPercent: (percent: number) => void;
  onChangeReconcileSeconds: (seconds: number) => void;
  onChangeFeedSource: (source: FeedSource) => void;
  onLogout: () => void;
}

/**
 * Settings modal (`<dialog>`). Owns its own DOM (no separate HTML file); opened
 * from the header Settings button. Holds the feed coverage setting, an Advanced
 * section for progressive-loading tuning, and the logout action.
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
          <span class="settings__label">Feed source</span>
          <select id="settings-feed-source" class="settings__input">
            ${feedSourceOptions(opts.feedSource, opts.lists)}
          </select>
        </label>
        <p class="settings__hint">
          Read your whole home timeline, or revolve the dashboard around a single
          Mastodon list. Applies on the next refresh.
        </p>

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

        <details class="settings__advanced">
          <summary>Advanced</summary>

          <label class="settings__field"
            title="Show the wall once this share of posts have finished loading, instead of waiting for the slowest.">
            <span class="settings__label">First-paint threshold (%)</span>
            <input
              id="settings-first-paint"
              class="settings__input"
              type="number"
              min="5"
              max="100"
              step="5"
              value="${opts.firstPaintPercent}"
            />
          </label>
          <p class="settings__hint">
            Show the wall once this share of posts have finished loading, instead
            of waiting for the slowest fetch.
          </p>

          <label class="settings__field"
            title="How often the wall nudges a few tiles toward their ranked position once scoring is on.">
            <span class="settings__label">Auto-ordering interval (seconds)</span>
            <input
              id="settings-reconcile"
              class="settings__input"
              type="number"
              min="1"
              step="1"
              value="${opts.reconcileSeconds}"
            />
          </label>
          <p class="settings__hint">
            How often the wall nudges a few tiles toward their ranked position
            (active once scoring is on).
          </p>
        </details>

        <div class="settings__actions">
          <button type="button" class="btn settings__logout" id="settings-logout">Log out</button>
          <button type="submit" class="btn">Done</button>
        </div>
      </form>`;
    root.appendChild(this.dialog);

    const sourceSelect = this.dialog.querySelector<HTMLSelectElement>("#settings-feed-source");
    sourceSelect?.addEventListener("change", () => {
      const value = sourceSelect.value;
      const source: FeedSource =
        value === "home" ? { kind: "home" } : { kind: "list", listId: value.slice("list:".length) };
      log.info("feed source changed", { source });
      this.opts.onChangeFeedSource(source);
    });

    this.onChange("#settings-min-hours", (n) => {
      log.info("min coverage changed", { hours: n });
      this.opts.onChangeMinHours(Math.max(0, n));
    });
    this.onChange("#settings-first-paint", (n) => {
      log.info("first-paint % changed", { percent: n });
      this.opts.onChangeFirstPaintPercent(n);
    });
    this.onChange("#settings-reconcile", (n) => {
      log.info("reconcile interval changed", { seconds: n });
      this.opts.onChangeReconcileSeconds(n);
    });
    this.dialog
      .querySelector<HTMLButtonElement>("#settings-logout")
      ?.addEventListener("click", () => this.opts.onLogout());
  }

  open(): void {
    this.dialog.showModal();
  }

  private onChange(selector: string, handler: (value: number) => void): void {
    const input = this.dialog.querySelector<HTMLInputElement>(selector);
    input?.addEventListener("change", () => handler(Number(input.value) || 0));
  }
}

/** `<option>`s for the feed-source select: Home plus each of the user's lists. */
function feedSourceOptions(current: FeedSource, lists: MastodonList[]): string {
  const selectedListId = current.kind === "list" ? current.listId : null;
  const homeSelected = current.kind === "home" ? " selected" : "";
  const options = [`<option value="home"${homeSelected}>Home timeline</option>`];
  for (const list of lists) {
    const selected = list.id === selectedListId ? " selected" : "";
    options.push(
      `<option value="list:${escapeHtml(list.id)}"${selected}>List: ${escapeHtml(list.title)}</option>`,
    );
  }
  return options.join("");
}
