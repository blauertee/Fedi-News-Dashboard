import { getStrings } from "../lang/Strings.js";
import type { LocaleChoice } from "../lang/locale.js";
import { el, fillPage } from "./dom.js";
import { languageSelect, type LanguagePickerState } from "./languagePicker.js";

type Status = "idle" | "pending" | "error";

/**
 * The sign-in screen. There is no global Fediverse login, so the user types the
 * address of their server; this view collects it and hands it back so the app can
 * drive `OAuthClient` (register → authorize → exchange). DOM only — it never
 * touches network or storage itself: it emits the instance the user entered and
 * renders whatever progress/error the app reports back. The language can be
 * switched before signing in (the app stores the choice and reloads).
 */
export class FediLogin {
  private readonly instance = el("input", "input");
  private readonly error = el("p", "field__error");
  private readonly status = el("p", "hint signin__say");
  private readonly submit = el("button", "btn btn--l", getStrings().login.submit);

  constructor(
    private readonly root: HTMLElement,
    private readonly onSubmit: (instance: string) => void,
    private readonly language: LanguagePickerState & { onChange: (choice: LocaleChoice) => void },
    /** Put the cursor in the address field on render (not on a new-tab page). */
    private readonly opts: { autofocus: boolean } = { autofocus: true },
  ) {}

  /** Render the page: what this is, the one question, what happens next. */
  render(): void {
    const s = getStrings().login;
    const { instance, error, status, submit } = this;
    instance.id = "login-instance";
    instance.type = "text";
    instance.inputMode = "url";
    instance.autocomplete = "off";
    instance.autocapitalize = "none";
    instance.spellcheck = false;
    instance.placeholder = s.instancePlaceholder;
    instance.setAttribute("aria-describedby", "login-error login-hint");
    error.id = "login-error";
    error.setAttribute("role", "alert");
    status.id = "login-status";
    status.setAttribute("role", "status");
    submit.id = "login-submit";
    submit.type = "submit";

    const field = el("label", "field");
    field.append(el("span", "field__label", s.instanceLabel), instance);
    const hint = el("p", "hint", s.instanceHint);
    hint.id = "login-hint";
    const form = el("form", "signin");
    form.noValidate = true;
    form.append(field, error, hint, submit, status, el("p", "hint signin__next", s.next));
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      if (submit.getAttribute("aria-disabled") === "true") return;
      const address = instance.value.trim();
      if (address) return this.onSubmit(address);
      this.setStatus("error", s.missingInstance);
      instance.focus();
    });

    const language = el("div", "language");
    const pick = languageSelect("login-language", "input", this.language);
    pick.addEventListener("change", () => this.language.onChange(pick.value));
    const label = el("label", "", getStrings().language.label);
    label.htmlFor = pick.id;
    language.append(label, pick);

    const title = el("h1", "", s.title);
    title.id = "login-title";
    const main = el("main", "column column--narrow");
    main.id = "front-page";
    main.append(title, el("p", "column__intro", s.intro), form, language);
    this.setStatus("idle");
    fillPage(this.root, main);
    if (this.opts.autofocus) instance.focus();
  }

  /** Reflect an in-flight or failed auth attempt back to the user. */
  setStatus(status: Status, message = ""): void {
    const failed = status === "error";
    this.error.textContent = failed ? message : "";
    this.error.hidden = !failed;
    if (failed) this.instance.setAttribute("aria-invalid", "true");
    else this.instance.removeAttribute("aria-invalid");
    this.status.textContent = failed ? "" : message;
    this.status.hidden = failed || message === "";
    this.submit.setAttribute("aria-disabled", String(status === "pending"));
  }
}
