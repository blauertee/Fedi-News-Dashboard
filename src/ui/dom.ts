/**
 * The one DOM-building helper the views share: an element with a class and,
 * optionally, plain text (set as `textContent`, so it is never parsed as HTML).
 * Small static pieces are built with it instead of an `innerHTML` template —
 * nothing to escape, and nothing for the add-on linter to flag.
 */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
