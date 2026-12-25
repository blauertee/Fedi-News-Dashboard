import type { FeedSource, MastodonList } from "../mastodon/MastodonApi.js";
import { escapeHtml } from "../util/url.js";
import { getConfig } from "../config/Config.js";
import { getStrings, format } from "../lang/Strings.js";
import { createLogger } from "../util/log.js";
import type { LocaleChoice } from "../lang/locale.js";
import { languageSelectHtml, type LanguagePickerState } from "./languagePicker.js";

const log = createLogger("settings-ui");

/** The values the dialog shows; re-read on every `open` so they're never stale. */
export interface SettingsValues {
  /** Current minimum timeline coverage, in hours. */
  minHours: number;
  /** First-paint threshold, as a percentage (0–100). */
  firstPaintPercent: number;
  /** Reconcile-tick interval, in seconds. */
  reconcileSeconds: number;
  /** Background refresh interval, in minutes (0 disables). */
  refreshMinutes: number;
  /** The currently selected feed source. */
  feedSource: FeedSource;
}

export interface SettingsDialogOptions {
  /** Current minimum timeline coverage, in hours. */
  minHours: number;
  /** First-paint threshold, as a percentage (0–100). */
  firstPaintPercent: number;
  /** Reconcile-tick interval, in seconds. */
  reconcileSeconds: number;
  /** Background refresh interval, in minutes (0 disables). */
  refreshMinutes: number;
  /** The currently selected feed source. */
  feedSource: FeedSource;
  /** The user's lists, offered as alternative feed sources. */
  lists: MastodonList[];
  /** The language select's state (the choice is fixed for the page's lifetime). */
  language: LanguagePickerState;
  /** A new language was picked — the App persists it and reloads. */
  onChangeLanguage: (choice: LocaleChoice) => void;
  onChangeMinHours: (hours: number) => void;
  onChangeFirstPaintPercent: (percent: number) => void;
  onChangeReconcileSeconds: (seconds: number) => void;
  onChangeRefreshMinutes: (minutes: number) => void;
  onChangeFeedSource: (source: FeedSource) => void;
  onLogout: () => void;
  /** The dialog closed — the App applies changes that need a wall rebuild once, here. */
  onClose?: () => void;
}

/**
 * Settings modal (`<dialog>`). Owns its own DOM (no separate HTML file); opened
 * from the header Settings button. Holds the feed coverage setting, the language, an Advanced
 * section for progressive-loading tuning, and the logout action.
 */
export class SettingsDialog {
  private readonly dialog: HTMLDialogElement;

  constructor(root: HTMLElement, private readonly opts: SettingsDialogOptions) {
    const s = getStrings().settings;
    const { FIRST_PAINT_FRACTION_MIN, RECONCILE_INTERVAL_MIN_MS } = getConfig().progressive;
    const { firstPaintStepPercent } = getConfig().ui.settingsDialog;
    // The inputs' lower bounds mirror SettingsStore's clamps (unit-converted).
    const firstPaintMin = Math.round(FIRST_PAINT_FRACTION_MIN * 100);
    const reconcileMin = Math.ceil(RECONCILE_INTERVAL_MIN_MS / 1000);
    this.dialog = document.createElement("dialog");
    this.dialog.className = "settings-dialog";
    this.dialog.innerHTML = `
      <form method="dialog" class="settings">
        <h2 class="settings__title">${escapeHtml(s.title)}</h2>
        <label class="settings__field">
          <span class="settings__label">${escapeHtml(s.feedSourceLabel)}</span>
          <select id="settings-feed-source" class="settings__input">
            ${feedSourceOptions(opts.feedSource, opts.lists)}
          </select>
        </label>
        <p class="settings__hint">${escapeHtml(s.feedSourceHint)}</p>

        <label class="settings__field">
          <span class="settings__label">${escapeHtml(s.minCoverageLabel)}</span>
          <input
            id="settings-min-hours"
            class="settings__input"
            type="number"
            min="0"
            step="1"
            value="${opts.minHours}"
          />
        </label>
        <p class="settings__hint">${escapeHtml(s.minCoverageHint)}</p>

        <label class="settings__field">
          <span class="settings__label">${escapeHtml(getStrings().language.label)}</span>
          ${languageSelectHtml("settings-language", "settings__input", opts.language)}
        </label>
        <p class="settings__hint">${escapeHtml(getStrings().language.hint)}</p>

        <details class="settings__advanced">
          <summary>${escapeHtml(s.advanced)}</summary>

          <label class="settings__field" title="${escapeHtml(s.firstPaintTitle)}">
            <span class="settings__label">${escapeHtml(s.firstPaintLabel)}</span>
            <input
              id="settings-first-paint"
              class="settings__input"
              type="number"
              min="${firstPaintMin}"
              max="100"
              step="${firstPaintStepPercent}"
              value="${opts.firstPaintPercent}"
            />
          </label>
          <p class="settings__hint">${escapeHtml(s.firstPaintHint)}</p>

          <label class="settings__field" title="${escapeHtml(s.reconcileTitle)}">
            <span class="settings__label">${escapeHtml(s.reconcileLabel)}</span>
            <input
              id="settings-reconcile"
              class="settings__input"
              type="number"
              min="${reconcileMin}"
              step="1"
              value="${opts.reconcileSeconds}"
            />
          </label>
          <p class="settings__hint">${escapeHtml(s.reconcileHint)}</p>

          <label class="settings__field" title="${escapeHtml(s.refreshTitle)}">
            <span class="settings__label">${escapeHtml(s.refreshLabel)}</span>
            <input
              id="settings-refresh"
              class="settings__input"
              type="number"
              min="0"
              step="1"
              value="${opts.refreshMinutes}"
            />
          </label>
          <p class="settings__hint">${escapeHtml(s.refreshHint)}</p>
        </details>

        <div class="settings__actions">
          <button type="button" class="btn settings__logout" id="settings-logout">${escapeHtml(s.logout)}</button>
          <button type="submit" class="btn">${escapeHtml(s.done)}</button>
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

    const languageSelect = this.dialog.querySelector<HTMLSelectElement>("#settings-language");
    languageSelect?.addEventListener("change", () => {
      log.info("language changed", { choice: languageSelect.value });
      this.opts.onChangeLanguage(languageSelect.value);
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
    this.onChange("#settings-refresh", (n) => {
      log.info("refresh interval changed", { minutes: n });
      this.opts.onChangeRefreshMinutes(Math.max(0, n));
    });
    this.dialog.querySelector<HTMLButtonElement>("#settings-logout")?.addEventListener("click", () => {
      this.dialog.close();
      this.opts.onLogout();
    });
    this.dialog.addEventListener("close", () => this.opts.onClose?.());
  }

  /** Open with the current values; `focus: "coverage"` puts the cursor in the time-span field. */
  open(values?: SettingsValues, focus?: "coverage" | "source"): void {
    if (values) this.sync(values);
    this.dialog.showModal();
    if (focus === "coverage") this.dialog.querySelector<HTMLInputElement>("#settings-min-hours")?.focus();
    if (focus === "source") this.dialog.querySelector<HTMLSelectElement>("#settings-feed-source")?.focus();
  }

  private sync(v: SettingsValues): void {
    const set = (selector: string, value: string): void => {
      const el = this.dialog.querySelector<HTMLInputElement | HTMLSelectElement>(selector);
      if (el) el.value = value;
    };
    set("#settings-feed-source", v.feedSource.kind === "list" ? `list:${v.feedSource.listId}` : "home");
    set("#settings-min-hours", String(v.minHours));
    set("#settings-first-paint", String(v.firstPaintPercent));
    set("#settings-reconcile", String(v.reconcileSeconds));
    set("#settings-refresh", String(v.refreshMinutes));
  }

  private onChange(selector: string, handler: (value: number) => void): void {
    const input = this.dialog.querySelector<HTMLInputElement>(selector);
    input?.addEventListener("change", () => handler(Number(input.value) || 0));
  }
}

/** `<option>`s for the feed-source select: Home plus each of the user's lists. */
function feedSourceOptions(current: FeedSource, lists: MastodonList[]): string {
  const s = getStrings().settings;
  const selectedListId = current.kind === "list" ? current.listId : null;
  const homeSelected = current.kind === "home" ? " selected" : "";
  const options = [`<option value="home"${homeSelected}>${escapeHtml(s.homeOption)}</option>`];
  for (const list of lists) {
    const selected = list.id === selectedListId ? " selected" : "";
    options.push(
      `<option value="list:${escapeHtml(list.id)}"${selected}>${escapeHtml(format(s.listOption, { title: list.title }))}</option>`,
    );
  }
  return options.join("");
}
