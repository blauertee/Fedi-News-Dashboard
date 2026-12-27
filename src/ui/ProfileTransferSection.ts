import type { FileTransfer } from "../platform/files/FileTransfer.js";
import type { ImportPlan, ParseResult, ProfilePart, ProfileProblem } from "../app/ProfileTransfer.js";
import { getConfig } from "../config/Config.js";
import { getStrings, format, formatDateTime, plural, type Strings } from "../lang/Strings.js";
import { createLogger } from "../util/log.js";
import { button, el } from "./dom.js";
import { createDialog, type DialogParts } from "./dialog.js";
import { settingRow } from "./formParts.js";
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
 * replaced. Owns its DOM (a setting for the Settings dialog plus its own
 * confirmation).
 */
export class ProfileTransferSection {
  readonly element: HTMLElement;
  private readonly message: HTMLElement;
  private readonly confirm: DialogParts;
  private readonly cancel: HTMLButtonElement;
  private readonly importButton: HTMLButtonElement;
  private pending: ImportPlan | null = null;

  constructor(root: HTMLElement, private readonly opts: ProfileTransferSectionOptions) {
    const s = getStrings().profileTransfer;
    const buttons = el("div", "btns");
    const exportButton = button("btn btn--soft", s.exportButton, () => void this.save());
    exportButton.id = "settings-export";
    this.importButton = button("btn btn--soft", s.importButton, () => void this.load());
    this.importButton.id = "settings-import";
    buttons.append(exportButton, this.importButton);
    this.message = el("p", "hint set__message");
    this.message.id = "settings-transfer-message";
    this.message.setAttribute("role", "status");
    this.message.hidden = true;
    this.element = settingRow(s.heading, s.hint, buttons, true);
    this.element.id = "settings-transfer";
    this.element.append(this.message);

    this.cancel = button("btn btn--soft", s.confirmCancel, () => this.confirm.dialog.close());
    this.cancel.id = "transfer-confirm-cancel";
    const replace = button("btn btn--alert", s.confirmReplace, () => {
      const plan = this.pending;
      this.confirm.dialog.close();
      if (plan) void this.replace(plan);
    });
    replace.id = "transfer-confirm-replace";
    this.confirm = createDialog(root, "transfer-confirm", s.confirmTitle, { question: true, foot: [this.cancel, replace] });
    this.confirm.dialog.addEventListener("close", () => (this.pending = null));
  }

  private async save(): Promise<void> {
    const s = getStrings().profileTransfer;
    try {
      const { fileName, text } = await this.opts.exportFile();
      const where = await this.opts.files.save(fileName, text, getConfig().profileTransfer.mimeType);
      this.say(where === "downloads" ? format(s.exportDone, { fileName }) : where === "chosen" ? s.exportDoneChosen : "", false);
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
    const parts = el("ul", "list");
    parts.append(...plan.parts.map((p) => el("li", "", partLabel(s, p, plan.blockedCount))));
    const content = [el("p", "", format(s.confirmIntro, { date: formatDateTime(Date.parse(plan.exportedAt)) })), parts, el("p", "hint", s.confirmKept)];
    if (plan.skipped.length > 0) {
      const skipped = el("ul", "list transfer-confirm__skipped");
      skipped.append(...plan.skipped.map((p) => el("li", "", partLabel(s, p, null))));
      content.push(el("p", "hint", s.confirmSkipped), skipped);
    }
    this.confirm.body.replaceChildren(...content, el("p", "hint", s.confirmWarning));
    this.pending = plan;
    showOverlay(this.confirm.dialog);
    this.cancel.focus(); // the safe choice is the default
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
    this.message.classList.toggle("set__message--error", isError);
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
