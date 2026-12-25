import { getConfig } from "../config/Config.js";
import { graphemes, isTidyText, tidyText } from "./text.js";
import { isImageDataUrl } from "./imageData.js";

/**
 * "My pages" — the start page's own shortcuts, since the dashboard replaces
 * the browser's new-tab page and its shortcuts with it. This module is the
 * pure part: what a shortcut is and which input is acceptable. Storage and
 * ordering live in `ShortcutStore`, opening one in the `Opener` seam
 * (`openHere`).
 */
export interface Shortcut {
  /** Stable id for editing and reordering; never shown. */
  id: string;
  label: string;
  /** Always https, already serialized by the URL parser. */
  url: string;
  /** An emoji or initials chosen by the person; absent = the label's initial. */
  symbol?: string;
  /** The site's own icon as a small image data URL, fetched once when the page was added. */
  icon?: string;
}

/** What an editor submits. Everything is checked here, nothing is trusted. */
export interface ShortcutInput {
  label: string;
  url: string;
  symbol?: string;
}

/** Why an input was refused — the editor's messages live under `startPage.shortcuts.problem`. */
export type ShortcutProblem =
  | "noLabel"
  | "noUrl"
  | "badUrl" // not a web address
  | "notHttps" // http:, javascript:, data:, file:, …
  | "tooLong"
  | "duplicate"
  | "full" // `startPage.shortcuts.maxShortcuts` reached
  | "gone"; // the shortcut was removed meanwhile (another tab)

export type UrlCheck = { ok: true; url: string } | { ok: false; problem: ShortcutProblem };

/** `name:` at the start — but not `host.tld:443`, which is an address without a scheme. */
const SCHEME = /^([a-z][a-z0-9+.-]*):(?!\d+(?:[/?#]|$))/i;

/**
 * Turn what someone typed or pasted into an https address. "www.bahn.de"
 * becomes "https://www.bahn.de/"; anything with another scheme is refused, as
 * are addresses with a user name or password in them (they disguise where a link
 * goes) and hosts without a dot (nothing a reader's web page lives on).
 */
export function checkShortcutUrl(raw: string): UrlCheck {
  const text = raw.trim();
  if (!text) return { ok: false, problem: "noUrl" };
  if (text.length > getConfig().startPage.shortcuts.maxUrlChars) return { ok: false, problem: "tooLong" };
  const scheme = SCHEME.exec(text)?.[1]?.toLowerCase();
  if (scheme && scheme !== "https") return { ok: false, problem: "notHttps" };
  let url: URL;
  try {
    url = new URL(scheme ? text : `https://${text}`);
  } catch {
    return { ok: false, problem: "badUrl" };
  }
  if (url.protocol !== "https:") return { ok: false, problem: "notHttps" };
  if (url.username || url.password) return { ok: false, problem: "badUrl" };
  if (!/^[^.].*\.[^.]+$/.test(url.hostname) && !url.hostname.startsWith("[")) return { ok: false, problem: "badUrl" };
  return { ok: true, url: url.href };
}

/** The text on the tile's symbol: the chosen one, else the label's first character. */
export function symbolOf(shortcut: Pick<Shortcut, "label" | "symbol">): string {
  return shortcut.symbol ?? (graphemes(shortcut.label)[0] ?? "").toLocaleUpperCase();
}

/** The chosen symbol as it is stored, or undefined for "use the initial". */
export function tidySymbol(raw: string | undefined): string | undefined {
  return tidyText(raw ?? "", getConfig().startPage.shortcuts.maxSymbolChars) || undefined;
}

/** Strict check of a stored or imported shortcut: exactly what `ShortcutStore` would have written. */
export function isShortcut(v: unknown): v is Shortcut {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  const cfg = getConfig().startPage.shortcuts;
  const { id, label, url, symbol, icon, ...rest } = v as Record<string, unknown>;
  if (Object.keys(rest).length > 0) return false;
  if (typeof id !== "string" || !/^[\w-]{1,40}$/.test(id)) return false;
  if (!isTidyText(label, cfg.maxLabelChars)) return false;
  if (typeof url !== "string") return false;
  const checked = checkShortcutUrl(url);
  if (!checked.ok || checked.url !== url) return false;
  if (symbol !== undefined && !isTidyText(symbol, cfg.maxSymbolChars)) return false;
  return icon === undefined || isImageDataUrl(icon, cfg.icon.maxIconBytes);
}

/** A whole stored list: every entry valid, ids and addresses unique, within the limit. */
export function isShortcutList(v: unknown): v is Shortcut[] {
  return (
    Array.isArray(v) &&
    v.length <= getConfig().startPage.shortcuts.maxShortcuts &&
    v.every(isShortcut) &&
    new Set(v.map((s) => s.id)).size === v.length &&
    new Set(v.map((s) => s.url)).size === v.length
  );
}
