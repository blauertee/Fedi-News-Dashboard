import type { SafeElement, SafeNode } from "../reader/sanitize.js";
import { el, link } from "./dom.js";

/**
 * An article's sanitised content as elements of the page. Every one is made here, and carries
 * only what is set here; text goes in as text. A link's plain tap is ours (`onLink`): in a WebView
 * following it would replace the app.
 */
export function articleDom(nodes: readonly SafeNode[], onLink: (href: string) => void): (Node | string)[] {
  return nodes.map((node) => (typeof node === "string" ? node : elementOf(node, onLink)));
}

function elementOf(node: SafeElement, onLink: (href: string) => void): HTMLElement {
  if (node.tag === "img") return articlePicture(node);
  const element = node.tag === "a" ? link("", node.href!, () => onLink(node.href!)) : el(node.tag, "");
  element.append(...articleDom(node.children, onLink));
  if (element instanceof HTMLTableCellElement) {
    if (node.colspan) element.colSpan = node.colspan;
    if (node.rowspan) element.rowSpan = node.rowspan;
  }
  if (element instanceof HTMLOListElement && node.start) element.start = node.start;
  if (node.tag !== "table") return element;
  // Wider than the column it is moved sideways, by itself.
  const box = el("div", "reading__table");
  box.tabIndex = 0;
  box.append(element);
  return box;
}

/** A picture from the publisher's website, which isn't told where it is shown. One that doesn't come leaves no hole. */
export function articlePicture({ src, alt, width, height }: SafeElement, isLazy = true): HTMLImageElement {
  const img = el("img", "");
  img.alt = alt ?? "";
  img.decoding = "async";
  img.referrerPolicy = "no-referrer";
  if (isLazy) img.loading = "lazy";
  // Its room is kept while it loads, so the text doesn't jump.
  if (width && height) Object.assign(img, { width, height });
  img.addEventListener("error", () => (img.closest("figure") ?? img).remove());
  img.src = src!;
  return img;
}
