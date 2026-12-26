import type { FileTransfer } from "../platform/files/FileTransfer.js";
import type { ImportPlan, ParseResult, ProfilePart, ProfileProblem } from "../app/ProfileTransfer.js";
import { getConfig } from "../config/Config.js";
import { getStrings, format, formatDateTime, plural, type Strings } from "../lang/Strings.js";
import { createLogger } from "../util/log.js";
import { el } from "./dom.js";
import { showOverlay } from "./overlays.js";

const log = createLogger("profile-transfer-ui");

export interface ProfileTransferSectionOptions {
  files: FileTransfer;
  /** Build the file to save. */
  exportFile: () => Promise<{ fileName: string; text: string }>;
  /** Validate a picked file's text (touches nothing). */
  parse: (text: string) => ParseResult;
  /**
   * Replace the profile with the plan and tell the other tabs; resolves once
   * stored (the caller reloads the page afterwards), rejects if storing failed
   * (the old profile is untouched then).
   */
  apply: (plan: ImportPlan) => Promise<void>;
}

/**
 * The "Back up or move your settings" block of the Settings dialog: save the
 * profile to a file, or load one after a confirmation that says what will be
 * replaced. Owns its DOM (a section for the Settings form plus its own
 * confirmation `<dialog>`); the App decides whether it is shown at all
 * (`FileTransfer.supported`).
 */
export class ProfileTransferSection {
  readonly element: HTMLElement;
  private readonly message: HTMLElement;
  private readonly confirm: HTMLDialogElement;
  private readonly importButton: HTMLButtonElement;
  private pending: ImportPlan | null = null;

  constructor(root: HTMLElement, private readonly opts: ProfileTransferSectionOptions) {
    const s = getStrings().profileTransfer;
    this.element = el("section", "settings__transfer");
    this.element.id = "settings-transfer";
    const buttons = el("div", "settings__transfer-buttons");
    const exportButton = el("button", "btn btn--soft", s.exportButton);
    exportButton.type = "button";
    exportButton.id = "settings-export";
    this.importButton = el("button", "btn btn--soft", s.importButton);
    this.importButton.type = "button";
    this.importButton.id = "settings-import";
    buttons.append(exportButton, this.importButton);
    this.message = el("p", "settings__hint settings__transfer-message");
    this.message.id = "settings-transfer-message";
    this.message.setAttribute("role", "status");
    this.message.hidden = true;
    this.element.append(
      el("h4", "set__name", s.heading),
      el("p", "settings__hint", s.hint),
      buttons,
      this.message,
    );
    exportButton.addEventListener("click", () => void this.save());
    this.importButton.addEventListener("click", () => void this.load());

    this.confirm = document.createElement("dialog");
    this.confirm.className = "confirm transfer-confirm";
    this.confirm.id = "transfer-confirm";
    root.appendChild(this.confirm);
    this.confirm.addEventListener("close", () => {
      const plan = this.pending;
      this.pending = null;
      if (plan && this.confirm.returnValue === "replace") void this.replace(plan);
    });
  }

  private async save(): Promise<void> {
    const s = getStrings().profileTransfer;
    try {
      const { fileName, text } = await this.opts.exportFile();
      this.opts.files.save(fileName, text, getConfig().profileTransfer.mimeType);
      this.say(format(s.exportDone, { fileName }), false);
    } catch (err) {
      log.warn("export failed", err);
      this.say(s.exportFailed, true);
    }
  }

  private async load(): Promise<void> {
    const s = getStrings().profileTransfer;
    const { mimeType, maxFileBytes } = getConfig().profileTransfer;
    this.say("", false);
    const file = await this.opts.files.pick(`${mimeType},.json`);
    if (!file) return;
    if (file.size > maxFileBytes) return this.refuse("tooLarge");
    let text: string;
    try {
      text = await file.text();
    } catch (err) {
      log.warn("reading the picked file failed", err);
      this.say(s.errorRead, true);
      return;
    }
    const result = this.opts.parse(text);
    if (!result.ok) return this.refuse(result.problem);
    this.ask(result.plan);
  }

  /** Show the confirmation for a validated plan. */
  private ask(plan: ImportPlan): void {
    const s = getStrings().profileTransfer;
    const form = el("form", "settings");
    form.method = "dialog";
    const parts = el("ul", "transfer-confirm__list");
    parts.append(...plan.parts.map((p) => el("li", "", partLabel(s, p, plan.blockedCount))));
    form.append(
      el("h2", "settings__title", s.confirmTitle),
      el("p", "", format(s.confirmIntro, { date: formatDateTime(Date.parse(plan.exportedAt)) })),
      parts,
      el("p", "settings__hint", s.confirmKept),
    );
    if (plan.skipped.length > 0) {
      const skipped = el("ul", "transfer-confirm__list transfer-confirm__skipped");
      skipped.append(...plan.skipped.map((p) => el("li", "", partLabel(s, p, null))));
      form.append(el("p", "settings__hint", s.confirmSkipped), skipped);
    }
    form.append(el("p", "settings__hint transfer-confirm__warning", s.confirmWarning));
    const actions = el("div", "settings__actions");
    const cancel = el("button", "btn btn--soft", s.confirmCancel);
    cancel.value = "cancel";
    const replace = el("button", "btn btn--soft settings__logout", s.confirmReplace);
    replace.value = "replace";
    replace.id = "transfer-confirm-replace";
    actions.append(cancel, replace);
    form.append(actions);
    this.confirm.replaceChildren(form);
    this.confirm.returnValue = "";
    this.pending = plan;
    showOverlay(this.confirm);
    cancel.focus(); // the safe choice is the default
  }

  private async replace(plan: ImportPlan): Promise<void> {
    const s = getStrings().profileTransfer;
    this.importButton.disabled = true;
    // Storing waits for a refresh that is running, which can take a while.
    this.say(s.importRunning, false);
    try {
      await this.opts.apply(plan);
      this.say(s.importDone, false);
    } catch (err) {
      log.error("import failed; the profile is unchanged", err);
      this.say(s.errorWrite, true);
      this.importButton.disabled = false;
    }
  }

  private refuse(problem: ProfileProblem): void {
    const s = getStrings().profileTransfer;
    const text: Record<ProfileProblem, string> = {
      tooLarge: s.errorTooLarge,
      notJson: s.errorNotJson,
      notProfile: s.errorNotProfile,
      newerFormat: s.errorNewerFormat,
      damaged: s.errorDamaged,
      nothingUsable: s.errorNothingUsable,
    };
    this.say(text[problem], true);
  }

  private say(text: string, isError: boolean): void {
    this.message.textContent = text;
    this.message.hidden = text === "";
    this.message.classList.toggle("settings__transfer-message--error", isError);
  }
}

/** A part's name for the confirmation; `blockedCount` null = name it without a count. */
function partLabel(s: Strings["profileTransfer"], part: ProfilePart, blockedCount: number | null): string {
  switch (part) {
    case "interests":
      return s.partInterests;
    case "blockedSites":
      return blockedCount === null ? s.partBlockedSitesPlain : plural(s.partBlockedSites, blockedCount);
    case "saved":
      return s.partSaved;
    case "settings":
      return s.partSettings;
    case "language":
      return s.partLanguage;
  }
}
