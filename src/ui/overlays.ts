import { getConfig } from "../config/Config.js";

/**
 * The browser's Back closes an open dialog before it leaves the view — as on a
 * phone. While any dialog opened through `showOverlay` is open, the page stands on
 * one history entry of its own; Back pops that and closes the topmost. Closed in
 * any other way, the entry is stepped back from. (The video player does the same by
 * itself: its frames add entries of their own.)
 */
const MARK = "fediOverlay";

const open: HTMLDialogElement[] = [];
/** The page is on our entry. */
let entered = false;
/** A step back from it is under way: until it lands, a new entry would be the one it removes. */
let leaving = false;
/** Dialogs that have closed, with the step back still to be decided on. */
let closing = 0;
let listening = false;

/** Open `dialog` as a modal that Back closes. */
export function showOverlay(dialog: HTMLDialogElement): void {
  if (dialog.open) return;
  listen();
  dialog.showModal();
  open.push(dialog);
  dialog.addEventListener("close", () => closed(dialog), { once: true });
  enter();
}

/** The dialog on top, if one is open: everything outside it is out of reach. */
export function topOverlay(): HTMLDialogElement | null {
  return open[open.length - 1] ?? null;
}

/** Close the dialog on top, as the phone's Back key does; false if none is open. */
export function closeTopOverlay(): boolean {
  const top = topOverlay();
  top?.close();
  return top !== null;
}

/**
 * Resolves once no step back is under way — to be waited for before a reload, which
 * the browser drops when the step lands: "Sign out" would leave the page standing.
 */
export async function steppedBack(): Promise<void> {
  const until = performance.now() + getConfig().ui.overlays.stepBackMs;
  const moving = (): boolean => leaving || closing > 0 || open.some((d) => !d.open);
  while (moving() && performance.now() < until) await new Promise((resolve) => setTimeout(resolve));
}

function enter(): void {
  if (entered || leaving) return;
  const state = history.state as Record<string, unknown> | null;
  try {
    // Reloaded with a dialog open, the page is on such an entry already.
    if (!state?.[MARK]) history.pushState({ ...state, [MARK]: true }, "");
    entered = true;
  } catch {
    entered = false; // a sandboxed page: Back just won't close it
  }
}

function closed(dialog: HTMLDialogElement): void {
  const at = open.indexOf(dialog);
  if (at >= 0) open.splice(at, 1);
  // One dialog may open another as it closes: then the entry stays for that.
  closing++;
  setTimeout(() => {
    closing--;
    if (open.length > 0 || !entered) return;
    entered = false;
    leaving = true;
    history.back();
  });
}

function listen(): void {
  if (listening) return;
  listening = true;
  window.addEventListener("popstate", () => {
    if (leaving) {
      leaving = false;
      if (open.length > 0) enter(); // opened while we were on the way back
      return;
    }
    if (!entered || (history.state as Record<string, unknown> | null)?.[MARK]) return;
    entered = false;
    open.pop()?.close();
    if (open.length > 0) enter();
  });
}
