import { getStrings } from "../lang/Strings.js";
import type { LocaleChoice } from "../lang/locale.js";
import { escapeHtml } from "../util/url.js";
import { languageSelectHtml, type LanguagePickerState } from "./languagePicker.js";

type Status = "idle" | "pending" | "error";

/**
 * First-run login view. There is no global Fediverse login, so the user types
 * their instance domain; this view collects it and hands it back so the app can
 * drive `OAuthClient` (register → authorize → exchange). DOM only — it never
 * touches network or storage itself: it emits the instance the user entered and
 * renders whatever progress/error the app reports back. A small language
 * select under the form lets a first-time user switch language before signing
 * in (the app persists the choice and reloads).
 */
export class FediLogin {
  constructor(
    private readonly root: HTMLElement,
    private readonly onSubmit: (instance: string) => void,
    private readonly language?: LanguagePickerState & { onChange: (choice: LocaleChoice) => void },
    /** Put the cursor in the instance field on render (not on a new-tab page). */
    private readonly opts: { autofocus: boolean } = { autofocus: true },
  ) {}

  /** Render the instance-input form into the shell's content area. */
  render(): void {
    const s = getStrings().login;
    const container = this.root.querySelector<HTMLElement>("#front-page") ?? this.root;
    container.innerHTML = `
      <section class="login">
        <h2 class="login__title">${escapeHtml(s.title)}</h2>
        <p class="login__hint">${escapeHtml(s.hint)}</p>
        <form class="login__form" id="login-form" novalidate>
          <input
            id="login-instance"
            class="login__input"
            type="text"
            inputmode="url"
            autocomplete="off"
            autocapitalize="none"
            spellcheck="false"
            placeholder="${escapeHtml(s.instancePlaceholder)}"
            aria-label="${escapeHtml(s.instanceAriaLabel)}"
          />
          <button class="btn login__submit" type="submit">${escapeHtml(s.submit)}</button>
        </form>
        <p class="login__status" id="login-status" role="status"></p>
        ${
          this.language
            ? `<label class="login__language">
                <span class="login__language-label">${escapeHtml(getStrings().language.label)}</span>
                ${languageSelectHtml("login-language", "login__language-select", this.language)}
              </label>`
            : ""
        }
      </section>`;

    const form = container.querySelector<HTMLFormElement>("#login-form");
    const input = container.querySelector<HTMLInputElement>("#login-instance");
    form?.addEventListener("submit", (e) => {
      e.preventDefault();
      const instance = input?.value.trim() ?? "";
      if (!instance) {
        this.setStatus("error", getStrings().login.missingInstance);
        return;
      }
      this.onSubmit(instance);
    });
    const language = container.querySelector<HTMLSelectElement>("#login-language");
    language?.addEventListener("change", () => this.language?.onChange(language.value));
    if (this.opts.autofocus) input?.focus();
  }

  /** Reflect an in-flight or failed auth attempt back to the user. */
  setStatus(status: Status, message = ""): void {
    const el = this.root.querySelector<HTMLElement>("#login-status");
    if (!el) return;
    el.dataset["status"] = status;
    el.textContent = message;
    const submit = this.root.querySelector<HTMLButtonElement>(".login__submit");
    if (submit) submit.disabled = status === "pending";
  }
}
