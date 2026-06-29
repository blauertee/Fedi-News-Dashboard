import type { TopicId, TopicNode, TopicTree } from "../domain/taxonomy.js";
import { isSeedRoot } from "../domain/taxonomy.js";
import { escapeHtml } from "../util/url.js";
import { getConfig } from "../config/Config.js";
import { getStrings, format } from "../lang/Strings.js";
import { createLogger } from "../util/log.js";

const log = createLogger("interests-ui");

export interface InterestsDialogOptions {
  /** Load the current topic tree (read fresh each time the panel opens). */
  loadTree: () => Promise<TopicTree>;
  /** Persist a node's new interest/priority. */
  onChangeInterest: (id: TopicId, value: number) => void;
}

/**
 * Visualizes the learned topic tree (README "Topics") and lets the user set a
 * per-topic **priority** — the same `interest` weight the `TopicScorer` reads
 * (`idf · (interest − parentInterest)`). The tree is rendered as a collapsible
 * hierarchy; clicking a node selects it and reveals a slider to nudge its
 * priority. Changes persist to the portable PROFILE tier via `TopicStore`.
 *
 * Kept deliberately dependency-free: the hierarchy is shallow and the dataset
 * small, so a plain nested-list widget is more portable across the dev page /
 * extension / Android targets than pulling in a charting library.
 */
export class InterestsDialog {
  private readonly dialog: HTMLDialogElement;
  private tree: TopicTree = {};
  private selected: TopicId | null = null;
  private readonly collapsed = new Set<TopicId>();

  constructor(root: HTMLElement, private readonly opts: InterestsDialogOptions) {
    this.dialog = document.createElement("dialog");
    this.dialog.className = "interests-dialog";
    root.appendChild(this.dialog);
  }

  /** Load the latest tree and open the modal. */
  async open(): Promise<void> {
    this.tree = await this.opts.loadTree();
    if (this.selected && !this.tree[this.selected]) this.selected = null;
    this.renderShell();
    this.renderTree();
    this.renderEditor();
    this.dialog.showModal();
    log.debug("interests opened", { nodes: Object.keys(this.tree).length });
  }

  /** Static frame: title, the tree container, the editor slot, and Done. */
  private renderShell(): void {
    const s = getStrings().interests;
    this.dialog.innerHTML = `
      <form method="dialog" class="interests">
        <h2 class="interests__title">${escapeHtml(s.title)}</h2>
        <p class="interests__hint">${escapeHtml(s.hint)}</p>
        <div class="interests__tree" id="interests-tree" role="tree"></div>
        <div class="interests__editor" id="interests-editor"></div>
        <div class="interests__actions">
          <button type="submit" class="btn">${escapeHtml(s.done)}</button>
        </div>
      </form>`;
  }

  private treeEl(): HTMLElement {
    return this.dialog.querySelector<HTMLElement>("#interests-tree")!;
  }

  private editorEl(): HTMLElement {
    return this.dialog.querySelector<HTMLElement>("#interests-editor")!;
  }

  private renderTree(): void {
    const container = this.treeEl();
    const roots = this.roots();
    if (roots.length === 0) {
      container.innerHTML = `<p class="interests__empty">${escapeHtml(getStrings().interests.empty)}</p>`;
      return;
    }
    container.innerHTML = "";
    const seen = new Set<TopicId>();
    for (const root of roots) container.appendChild(this.renderNode(root, 0, seen));
  }

  /** Root nodes (no parent), most-used first; empty seed roots sort last. */
  private roots(): TopicNode[] {
    return Object.values(this.tree)
      .filter((n) => n.parents.length === 0)
      .sort(byUsefulness);
  }

  private childrenOf(node: TopicNode): TopicNode[] {
    return node.children
      .map((id) => this.tree[id])
      .filter((n): n is TopicNode => Boolean(n))
      .sort(byUsefulness);
  }

  /** One node row plus (when expanded) its children, recursively. */
  private renderNode(node: TopicNode, depth: number, seen: Set<TopicId>): HTMLElement {
    const li = document.createElement("div");
    li.className = "topic";
    li.setAttribute("role", "treeitem");

    const children = seen.has(node.id) ? [] : this.childrenOf(node);
    seen.add(node.id);
    const expandable = children.length > 0;
    const isCollapsed = this.collapsed.has(node.id);

    const row = document.createElement("div");
    row.className = "topic__row";
    if (node.id === this.selected) row.classList.add("topic__row--selected");
    row.style.paddingLeft = `${8 + depth * 16}px`;
    row.innerHTML = `
      <span class="topic__twisty">${expandable ? (isCollapsed ? "&#9656;" : "&#9662;") : ""}</span>
      <span class="topic__label">${escapeHtml(node.label)}</span>
      <span class="topic__df" title="${escapeHtml(format(getStrings().interests.dfTitle, { count: node.df }))}">${node.df}</span>
      ${priorityChip(node.interest)}`;

    row.addEventListener("click", (e) => {
      // A click on the twisty toggles; anywhere else selects.
      if (expandable && (e.target as HTMLElement).classList.contains("topic__twisty")) {
        this.toggle(node.id);
      } else {
        this.select(node.id);
      }
    });
    li.appendChild(row);

    if (expandable && !isCollapsed) {
      const group = document.createElement("div");
      group.className = "topic__children";
      group.setAttribute("role", "group");
      for (const child of children) group.appendChild(this.renderNode(child, depth + 1, seen));
      li.appendChild(group);
    }
    return li;
  }

  private toggle(id: TopicId): void {
    if (this.collapsed.has(id)) this.collapsed.delete(id);
    else this.collapsed.add(id);
    this.renderTree();
  }

  private select(id: TopicId): void {
    this.selected = id;
    this.renderTree();
    this.renderEditor();
  }

  /** The slider/number editor for the currently selected node. */
  private renderEditor(): void {
    const s = getStrings().interests;
    const { priorityMin, priorityMax, priorityStep } = getConfig().ui.interests;
    const editor = this.editorEl();
    const node = this.selected ? this.tree[this.selected] : null;
    if (!node) {
      editor.innerHTML = `<p class="interests__editor-empty">${escapeHtml(s.editorEmpty)}</p>`;
      return;
    }

    const parent = node.parents[0] ? this.tree[node.parents[0]] : null;
    const lineage = parent
      ? format(s.lineageRelative, { parent: `<strong>${escapeHtml(parent.label)}</strong>` })
      : isSeedRoot(node.id)
        ? escapeHtml(s.lineageTopLevel)
        : escapeHtml(s.lineageStandalone);

    editor.innerHTML = `
      <div class="interests__editor-head">
        <span class="interests__editor-name">${escapeHtml(node.label)}</span>
        <span class="interests__editor-lineage">${lineage}</span>
      </div>
      <div class="interests__slider-row">
        <span class="interests__slider-end">${escapeHtml(s.sliderDown)}</span>
        <input
          id="interests-range"
          class="interests__slider"
          type="range"
          min="${priorityMin}"
          max="${priorityMax}"
          step="${priorityStep}"
          value="${node.interest}"
        />
        <span class="interests__slider-end">${escapeHtml(s.sliderUp)}</span>
        <input
          id="interests-number"
          class="interests__number"
          type="number"
          min="${priorityMin}"
          max="${priorityMax}"
          step="${priorityStep}"
          value="${round1(node.interest)}"
        />
      </div>`;

    const range = editor.querySelector<HTMLInputElement>("#interests-range")!;
    const number = editor.querySelector<HTMLInputElement>("#interests-number")!;
    const apply = (raw: number): void => {
      const value = clamp(raw);
      range.value = String(value);
      number.value = String(round1(value));
      this.setInterest(node.id, value);
    };
    range.addEventListener("input", () => apply(Number(range.value)));
    number.addEventListener("change", () => apply(Number(number.value) || 0));
  }

  /** Update the in-memory node, refresh its chip, and persist. */
  private setInterest(id: TopicId, value: number): void {
    const node = this.tree[id];
    if (!node) return;
    node.interest = value;
    // Refresh just this row's chip without collapsing the user's place.
    this.renderTree();
    this.opts.onChangeInterest(id, value);
  }
}

/** Sort by document frequency desc, then label — keeps busy topics on top. */
function byUsefulness(a: TopicNode, b: TopicNode): number {
  if (b.df !== a.df) return b.df - a.df;
  return a.label.localeCompare(b.label);
}

function priorityChip(interest: number): string {
  if (Math.abs(interest) < 1e-9) return "";
  const dir = interest > 0 ? "up" : "down";
  const sign = interest > 0 ? "+" : "";
  return `<span class="topic__prio topic__prio--${dir}">${sign}${round1(interest)}</span>`;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function clamp(n: number): number {
  const { priorityMin, priorityMax } = getConfig().ui.interests;
  return Math.min(priorityMax, Math.max(priorityMin, n));
}
