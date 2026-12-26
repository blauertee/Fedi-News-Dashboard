import { el } from "./dom.js";

/** The building blocks of the settings and the setup checklist: one look for one kind of question. */

/** One setting: what it is on the left, its control on the right — or below it, when `wide`. */
export function settingRow(name: string, hint: string, control: HTMLElement | null, wide = false): HTMLElement {
  const box = el("div", `set${wide ? " set--wide" : ""}`);
  const text = el("div", "set__text");
  text.append(el("p", "set__name", name));
  if (hint) text.append(el("p", "hint", hint));
  box.append(text);
  if (control) {
    const side = el("div", "set__control");
    side.append(control);
    box.append(side);
  }
  return box;
}

/** The switch alone; `name` is what it is called for a screen reader. */
export function switchInput(id: string, name: string, on: boolean, change: (on: boolean) => void): HTMLInputElement {
  const input = el("input", "");
  input.id = id;
  input.type = "checkbox";
  input.setAttribute("role", "switch");
  input.setAttribute("aria-label", name);
  input.checked = on;
  input.addEventListener("change", () => change(input.checked));
  return input;
}

/** A setting that is on or off. */
export function toggleRow(id: string, name: string, hint: string, on: boolean, change: (on: boolean) => void): HTMLElement {
  const label = el("label", "switch");
  label.append(switchInput(id, name, on, change));
  const box = settingRow(name, hint, label);
  box.classList.add("set--switch");
  return box;
}

/** One of a few, as real radio buttons under a common skin. */
export function choice<V extends string>(name: string, label: string, options: [V, string][], change: (value: V) => void): HTMLElement {
  const box = el("div", "group");
  const title = el("span", "group__label", label);
  title.id = `${name}-label`;
  const row = el("div", "choice");
  row.setAttribute("role", "radiogroup");
  row.setAttribute("aria-labelledby", title.id);
  for (const [value, text] of options) {
    const input = el("input", "");
    input.type = "radio";
    input.name = name;
    input.value = value;
    input.addEventListener("change", () => change(value));
    const option = el("label", "");
    option.append(input, el("span", "", text));
    row.append(option);
  }
  box.append(title, row);
  return box;
}

/** One of a few that take a sentence to explain: large rows, one under the other. */
export function radioList<V extends string>(name: string, label: string, options: readonly { id: V; name: string; note: string }[], chosen: V, change: (value: V) => void): HTMLElement {
  const list = el("div", "checks checks--one");
  list.setAttribute("role", "radiogroup");
  list.setAttribute("aria-label", label);
  for (const o of options) {
    const input = el("input", "");
    input.type = "radio";
    input.name = name;
    input.value = o.id;
    input.checked = o.id === chosen;
    input.addEventListener("change", () => change(o.id));
    const row = el("label", "check");
    const text = el("span", "", o.name);
    text.append(el("small", "", o.note));
    row.append(input, text);
    list.append(row);
  }
  return list;
}

/** Tick the one of a `choice` that has `value`. */
export function setChoice(choice: HTMLElement, value: string): void {
  for (const input of choice.querySelectorAll("input")) input.checked = input.value === value;
}

export function selectBox(id: string, label: string, options: [string, string][], value: string, change: (value: string) => void): HTMLSelectElement {
  const s = el("select", "input");
  s.id = id;
  s.setAttribute("aria-label", label);
  s.append(...options.map(([v, text]) => optionOf(v, text)));
  s.value = value;
  s.addEventListener("change", () => change(s.value));
  return s;
}

export function optionOf(value: string, label: string): HTMLOptionElement {
  const o = el("option", "", label);
  o.value = value;
  return o;
}

/** A line of text to fill in; `change` is called when it was changed and left. */
export function textField(id: string, label: string, value: string, maxLength: number, change?: (value: string) => void): HTMLInputElement {
  const input = el("input", "input");
  input.id = id;
  input.type = "text";
  input.autocomplete = "off";
  input.maxLength = maxLength;
  input.value = value;
  input.setAttribute("aria-label", label);
  if (change) input.addEventListener("change", () => change(input.value));
  return input;
}

export interface CheckOption {
  id: string;
  name: string;
  /** Something to know about it, in small print. */
  note?: string;
}

/**
 * Large rows to tick. `chosen` keeps the order in which they were ticked; once
 * `max` are, the others can't be; the last `min` can't be unticked.
 */
export function checkList(options: CheckOption[], chosen: readonly string[], max: number, change: (chosen: string[]) => void, min = 0): HTMLElement {
  let ids = [...chosen];
  const list = el("div", "checks");
  const boxes: HTMLInputElement[] = [];
  const sync = (): void => {
    for (const b of boxes) b.disabled = b.checked ? ids.length <= min : ids.length >= max;
  };
  for (const o of options) {
    const box = el("input", "");
    box.type = "checkbox";
    box.value = o.id;
    box.checked = ids.includes(o.id);
    box.addEventListener("change", () => {
      ids = box.checked ? [...ids, o.id] : ids.filter((id) => id !== o.id);
      sync();
      change(ids);
    });
    boxes.push(box);
    const label = el("label", "check");
    const text = el("span", "", o.name);
    if (o.note) text.append(el("small", "", o.note));
    label.append(box, text);
    list.append(label);
  }
  sync();
  return list;
}
