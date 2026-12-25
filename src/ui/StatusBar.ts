import type { AppError } from "../platform/net/NetErrors.js";
import { retryAtOf } from "../platform/net/NetErrors.js";
import { getStrings, format } from "../lang/Strings.js";
import { getConfig } from "../config/Config.js";
import { escapeHtml } from "../util/url.js";
import { actionLabel, errorText, updatedText, type ErrorAction } from "./statusText.js";

export interface StatusBarOptions {
  /** The user's instance, named in error messages. */
  instance: string;
  /** Manual refresh (and "Try again"). */
  onRefresh: () => void;
  /** "Sign in again" after the server rejected the token. */
  onSignIn: () => void;
}

/**
 * The header status area: when the wall was last updated ("Updated 5 minutes
 * ago", re-rendered live from the shared last-refresh time), a manual refresh
 * button (disabled with a spinner while a refresh runs, showing its progress),
 * the offline state, and a friendly error with the one action that helps —
 * "Sign in again" for a rejected token, "Try again" for a network or server
 * failure, nothing but a calm "retrying at HH:MM" for a rate limit.
 *
 * Precedence: refreshing > offline > error > "Updated …". DOM only; the App
 * feeds it state.
 */
export class StatusBar {
  private readonly element: HTMLElement;
  private readonly text: HTMLElement;
  private readonly action: HTMLButtonElement;
  private readonly refresh: HTMLButtonElement;
  private updatedAt: number | null = null;
  private refreshing: { done: number; total: number } | null = null;
  private offline = false;
  private error: AppError | null = null;
  private currentAction: ErrorAction = null;

  constructor(bar: HTMLElement, private readonly opts: StatusBarOptions) {
    const s = getStrings().status;
    this.element = document.createElement("div");
    this.element.className = "status";
    this.element.innerHTML = `
      <p class="status__text" role="status" aria-live="polite"></p>
      <button type="button" class="btn btn--small status__action" hidden></button>
      <button type="button" class="btn status__refresh" title="${escapeHtml(s.refreshTitle)}" aria-label="${escapeHtml(s.refresh)}">
        <span class="status__icon" aria-hidden="true">↻</span>
        <span class="status__refresh-label">${escapeHtml(s.refresh)}</span>
      </button>`;
    this.text = this.element.querySelector<HTMLElement>(".status__text")!;
    this.action = this.element.querySelector<HTMLButtonElement>(".status__action")!;
    this.refresh = this.element.querySelector<HTMLButtonElement>(".status__refresh")!;
    // Between the title and the header buttons.
    const actions = bar.querySelector(".app__actions");
    if (actions) bar.insertBefore(this.element, actions);
    else bar.appendChild(this.element);

    this.refresh.addEventListener("click", () => this.opts.onRefresh());
    this.action.addEventListener("click", () => {
      if (this.currentAction === "signIn") this.opts.onSignIn();
      else if (this.currentAction === "retry") this.opts.onRefresh();
    });
    setInterval(() => this.render(), getConfig().ui.statusBar.tickMs);
    this.render();
  }

  /** The shared last-successful-refresh time (any tab). */
  setUpdatedAt(at: number | null): void {
    this.updatedAt = at;
    this.render();
  }

  /** A refresh started (or progressed): show "Updating…" and disable the button. */
  setRefreshing(progress: { done: number; total: number } = { done: 0, total: 0 }): void {
    this.refreshing = progress;
    this.render();
  }

  /** The refresh ended: `error` on failure, else a success clears any error. */
  finish(error?: AppError | null): void {
    this.refreshing = null;
    this.error = error ?? null;
    this.render();
  }

  /** Clear the error without a refresh of our own (another tab succeeded). */
  clearError(): void {
    this.error = null;
    this.render();
  }

  setOffline(offline: boolean): void {
    this.offline = offline;
    this.render();
  }

  private render(): void {
    const s = getStrings().status;
    let text: string;
    let action: ErrorAction = null;
    let tone = "ok";
    if (this.refreshing) {
      const { done, total } = this.refreshing;
      text = total > 0 ? format(s.updatingProgress, { done, total }) : s.updating;
      tone = "busy";
    } else if (this.offline) {
      text = errorText("offline", { instance: this.opts.instance }).text;
      tone = "offline";
    } else if (this.error) {
      const view = errorText(this.error.kind, {
        instance: this.opts.instance,
        retryAt: retryAtOf(this.error),
      });
      text = view.text;
      action = view.action;
      tone = this.error.kind === "rateLimited" ? "paused" : "error";
    } else {
      text = updatedText(this.updatedAt, Date.now());
    }
    this.element.dataset["tone"] = tone;
    // Screen readers announce trouble, not every "Updated 6 minutes ago" or
    // "Updating… 4 of 60" — and setting the same text again would repeat it.
    this.text.setAttribute("aria-live", tone === "ok" || tone === "busy" ? "off" : "polite");
    if (this.text.textContent !== text) this.text.textContent = text;
    this.currentAction = action;
    this.action.hidden = action === null;
    if (action) this.action.textContent = actionLabel(action);
    this.refresh.disabled = this.refreshing !== null;
    this.refresh.setAttribute("aria-busy", String(this.refreshing !== null));
  }
}
