import { capacitor } from "../native/capacitor.js";
import { getConfig } from "../../config/Config.js";

/** A file the user picked: enough to check its size before reading it. */
export interface PickedFile {
  name: string;
  size: number;
  text(): Promise<string>;
}

/** Where a file went: among the browser's downloads, to a place the user chose, or nowhere, as they thought better of it. */
export type SavedTo = "downloads" | "chosen" | null;

/**
 * Handing the user a file to keep, and letting them pick one to load — the
 * seam behind "Save my settings to a file" / "Load settings from a file".
 * Target-specific like opening a link (`platform/open/Opener.ts`), so it is
 * chosen once in `app/Bootstrap.ts`.
 */
export interface FileTransfer {
  /** Give the user `text` as a file named `fileName`. */
  save(fileName: string, text: string, mimeType: string): Promise<SavedTo>;
  /** Let the user pick one file (`accept` filters the picker); null if they cancel. */
  pick(accept: string): Promise<PickedFile | null>;
}

/**
 * Dev page, standalone `file://` page and extension: a Blob behind an `<a
 * download>` (no `window.open`, no new tab), and a hidden `<input type=file>`.
 */
export class BrowserFileTransfer implements FileTransfer {
  async save(fileName: string, text: string, mimeType: string): Promise<SavedTo> {
    const url = URL.createObjectURL(new Blob([text], { type: mimeType }));
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName;
    a.hidden = true;
    document.body.appendChild(a); // Firefox only follows an attached anchor
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), getConfig().profileTransfer.revokeUrlDelayMs);
    return "downloads";
  }

  pick(accept: string): Promise<PickedFile | null> {
    return new Promise((resolve) => {
      const input = document.createElement("input");
      input.type = "file";
      input.accept = accept;
      input.addEventListener("change", () => resolve(input.files?.[0] ?? null), { once: true });
      input.addEventListener("cancel", () => resolve(null), { once: true });
      input.click();
    });
  }
}

/**
 * Android (Capacitor WebView): a download goes nowhere there, so the file is written by
 * the app's own small plugin, to wherever the user says in the system's "Save as …" window
 * (which needs no permission). Picking one works like in a browser, through the WebView —
 * without a filter: a file that came from a computer often has no type on a phone, and would
 * be greyed out. What is in it is checked anyway.
 */
export class NativeFileTransfer extends BrowserFileTransfer {
  override async save(fileName: string, text: string, mimeType: string): Promise<SavedTo> {
    const { saved } = await capacitor().Plugins.FileSaver.save({ name: fileName, mimeType, text });
    return saved ? "chosen" : null;
  }

  override pick(): Promise<PickedFile | null> {
    return super.pick("");
  }
}
