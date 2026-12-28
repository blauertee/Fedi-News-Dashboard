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

/** What stands above everything else in a new tab (ui/StartBlock.ts); null on every other page. */
export function startBlockIn(root: HTMLElement): HTMLElement | null {
  return root.querySelector<HTMLElement>(":scope > .start");
}

/**
 * Give the page these contents in place of all it has — but for the start block of a new tab:
 * that stays where it is, first, as taking it out for a moment would cost the focus of
 * somebody who is typing in it.
 */
export function fillPage(root: HTMLElement, ...contents: HTMLElement[]): void {
  const start = startBlockIn(root);
  if (!start) return root.replaceChildren(...contents);
  for (const child of [...root.children]) if (child !== start) child.remove();
  root.append(...contents);
}

/** A button with its label and what a click does. */
export function button(className: string, label: string, onClick: (e: MouseEvent) => void): HTMLButtonElement {
  const b = el("button", className, label);
  b.type = "button";
  b.addEventListener("click", onClick);
  return b;
}

/**
 * A real link whose plain click is ours: `go` decides where it leads (the
 * platform's `Opener`, the player). With Ctrl, Shift, or the middle button the
 * browser does what it always does with a link; `elsewhere` is told that it was
 * opened that way.
 */
export function link(className: string, href: string, go: () => void, elsewhere: () => void = () => {}): HTMLAnchorElement {
  const a = el("a", className);
  a.href = href;
  a.addEventListener("click", (e) => {
    if (e.ctrlKey || e.metaKey || e.shiftKey) return elsewhere();
    e.preventDefault();
    go();
  });
  a.addEventListener("auxclick", (e) => {
    if (e.button === 1) elsewhere();
  });
  return a;
}

/** Close a `<dialog>` on a click beside it — one that also started there. */
export function closeOnBackdrop(dialog: HTMLDialogElement): void {
  const beside = (e: MouseEvent): boolean => {
    if (e.target !== dialog) return false;
    const box = dialog.getBoundingClientRect();
    return e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom;
  };
  let pressed = false;
  dialog.addEventListener("mousedown", (e) => (pressed = beside(e)));
  dialog.addEventListener("click", (e) => {
    if (pressed && beside(e)) dialog.close();
    pressed = false;
  });
}

/**
 * Move along `items` with the arrow keys, Home and End; returns the one to focus, or
 * null for another key. In a `row` Up and Down are such: they scroll the page.
 */
export function arrowTarget<T>(key: string, items: readonly T[], current: T, row = false): T | null {
  const at = items.indexOf(current);
  if (at < 0 || items.length === 0) return null;
  const n = items.length;
  if (key === "ArrowRight" || (key === "ArrowDown" && !row)) return items[(at + 1) % n]!;
  if (key === "ArrowLeft" || (key === "ArrowUp" && !row)) return items[(at - 1 + n) % n]!;
  if (key === "Home") return items[0]!;
  if (key === "End") return items[n - 1]!;
  return null;
}
