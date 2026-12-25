import { getConfig } from "../../config/Config.js";

/** A file the user picked: enough to check its size before reading it. */
export interface PickedFile {
  name: string;
  size: number;
  text(): Promise<string>;
}

/**
 * Handing the user a file to keep, and letting them pick one to load — the
 * seam behind "Save my settings to a file" / "Load settings from a file".
 * Target-specific like opening a link (`platform/open/Opener.ts`), so it is
 * chosen once in `app/Bootstrap.ts`.
 */
export interface FileTransfer {
  /** False where neither direction works; the UI hides the controls then. */
  readonly supported: boolean;
  /** Offer `text` as a download named `fileName`. */
  save(fileName: string, text: string, mimeType: string): void;
  /** Let the user pick one file (`accept` filters the picker); null if they cancel. */
  pick(accept: string): Promise<PickedFile | null>;
}

/**
 * Dev page, standalone `file://` page and extension: a Blob behind an `<a
 * download>` (no `window.open`, no new tab), and a hidden `<input type=file>`.
 */
export class BrowserFileTransfer implements FileTransfer {
  readonly supported = true;

  save(fileName: string, text: string, mimeType: string): void {
    const url = URL.createObjectURL(new Blob([text], { type: mimeType }));
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName;
    a.hidden = true;
    document.body.appendChild(a); // Firefox only follows an attached anchor
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), getConfig().profileTransfer.revokeUrlDelayMs);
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
 * Android (Capacitor WebView): a Blob download goes nowhere there, and the app
 * ships no Filesystem/Share plugin to write a file natively — so the feature is
 * switched off on this target rather than offering buttons that fail.
 */
export class UnsupportedFileTransfer implements FileTransfer {
  readonly supported = false;

  save(): void {
    throw new Error("file transfer is not available on this target");
  }

  pick(): Promise<PickedFile | null> {
    return Promise.resolve(null);
  }
}
