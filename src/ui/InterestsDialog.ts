import type { InterestRow } from "../topics/interestRows.js";
import { getConfig } from "../config/Config.js";
import { getStrings, format } from "../lang/Strings.js";
import { button, el } from "./dom.js";
import { createDialog, type DialogParts } from "./dialog.js";
import { icon } from "./icons.js";
import { showOverlay } from "./overlays.js";

export interface InterestsDialogOptions {
  /** Every topic, the most telling first; read anew each time the dialog opens. */
  load(): Promise<InterestRow[]>;
  /** The user chose a level (index into `ui.interests.levels`): it holds until reset. */
  onChoose(id: string, level: number): void;
  /** Back to "normal", and to learning from what is opened. */
  onReset(id: string): void;
}

/**
 * The topics as a plain list: what the user chose, what the page has learned, and
 * on request the rest. Each has a step less and a step more over five levels.
 * Choosing one is what keeps the page from changing it; "Reset" hands it back. The
 * rows stay where they are while the dialog is open.
 */
export class InterestsDialog {
  private readonly parts: DialogParts;
  private readonly search: HTMLInputElement;
  private readonly lists = el("div", "lists");
  private rows: InterestRow[] = [];
  private all = false;

  constructor(
    root: HTMLElement,
    private readonly opts: InterestsDialogOptions,
  ) {
    const s = getStrings().interests;
    this.parts = createDialog(root, "interests-dialog", s.title, { size: "l", tall: true });
    this.search = el("input", "input");
    this.search.id = "interests-search";
    this.search.type = "search";
    this.search.placeholder = s.search;
    this.search.setAttribute("aria-label", s.search);
    this.search.addEventListener("input", () => this.draw());
    this.parts.body.append(el("p", "hint", s.hint), this.search, this.lists);
  }

  async open(): Promise<void> {
    this.rows = await this.opts.load();
    this.search.value = "";
    this.all = false;
    this.draw();
    showOverlay(this.parts.dialog);
    this.parts.body.scrollTop = 0;
  }

  private draw(): void {
    const s = getStrings().interests;
    const { learnedMax, othersMax } = getConfig().ui.interests;
    const query = this.search.value.trim().toLocaleLowerCase();
    const found = this.rows.filter((r) => r.label.toLocaleLowerCase().includes(query));
    const learned = found.filter((r) => r.learned).slice(0, learnedMax);
    const others = found.filter((r) => !r.chosen && !learned.includes(r));
    const section = (title: string, rows: InterestRow[]): HTMLElement[] => (rows.length > 0 ? [topicList(title, rows, this.opts)] : []);
    const parts = [...section(s.chosen, found.filter((r) => r.chosen)), ...section(s.learned, learned)];
    if (query !== "" || this.all) parts.push(...section(s.others, others.slice(0, othersMax)));
    if (parts.length === 0) parts.push(el("p", "hint", query === "" ? s.empty : s.none));
    if (query === "" && !this.all && others.length > 0) {
      const more = button("btn btn--soft", s.showAll, () => {
        this.all = true;
        this.draw();
        this.lists.querySelector<HTMLElement>("section:last-child button")?.focus({ preventScroll: true });
      });
      more.id = "interests-all";
      parts.push(more);
    }
    this.lists.replaceChildren(...parts);
  }
}

function topicList(title: string, rows: InterestRow[], opts: InterestsDialogOptions): HTMLElement {
  const box = el("section", "");
  const list = el("ul", "topics");
  list.append(...rows.map((r) => topicRow(r, opts)));
  box.append(el("h3", "lists__head", title), list);
  return box;
}

/** − Level +, and "Reset" once the user has chosen. Changes `row` along with what is shown. */
function topicRow(row: InterestRow, opts: InterestsDialogOptions): HTMLElement {
  const s = getStrings().interests;
  const names = [s.level.hide, s.level.less, s.level.normal, s.level.more, s.level.love];
  const last = getConfig().ui.interests.levels.length - 1;
  const topic = row.label;
  const li = el("li", "");
  li.dataset["topic"] = row.id;
  const name = el("span", "topics__name", topic);
  const reset = button("act", s.reset, () => {
    row.chosen = false;
    row.level = names.indexOf(s.level.normal);
    opts.onReset(row.id);
    sync();
    less.focus();
  });
  reset.setAttribute("aria-label", format(s.resetLabel, { topic }));
  const step = el("span", "step");
  const level = el("output", "");
  const by = (change: number): HTMLButtonElement => {
    const b = button("", "", () => {
      const next = row.level + change;
      if (next < 0 || next > last) return;
      row.level = next;
      row.chosen = true;
      opts.onChoose(row.id, next);
      sync();
    });
    b.append(icon(change < 0 ? "minus" : "plus"));
    b.setAttribute("aria-label", format(change < 0 ? s.lessOf : s.moreOf, { topic }));
    return b;
  };
  const less = by(-1);
  const more = by(1);
  const sync = (): void => {
    level.textContent = names[row.level] ?? "";
    step.classList.toggle("step--set", row.chosen);
    reset.hidden = !row.chosen;
    // Still reachable at the end of the scale, so the keyboard doesn't lose its place.
    less.setAttribute("aria-disabled", String(row.level === 0));
    more.setAttribute("aria-disabled", String(row.level === last));
  };
  sync();
  name.append(reset);
  step.append(less, level, more);
  li.append(name, step);
  return li;
}
