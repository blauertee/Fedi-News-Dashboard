import type { TopicId, TopicNode, TopicTree } from "../domain/taxonomy.js";
import { isSeedRoot } from "../domain/taxonomy.js";
import { escapeHtml } from "../util/url.js";
import { el } from "./dom.js";
import { getConfig } from "../config/Config.js";
import { getStrings, format, plural, formatNumber, formatPercent } from "../lang/Strings.js";
import { createLogger } from "../util/log.js";
import { showOverlay } from "./overlays.js";

const log = createLogger("interests-ui");

export interface InterestsDialogOptions {
  /** Load the current topic tree (read fresh each time the panel opens). */
  loadTree: () => Promise<TopicTree>;
  /** Persist a node's new affinity (0..1). */
  onChangeInterest: (id: TopicId, value: number) => void;
  /** Persist a node's lock state (true = freeze automatic learning). */
  onToggleLock: (id: TopicId, locked: boolean) => void;
}

/**
 * Visualizes the learned topic tree (README "Topics") and lets the user set a
 * per-topic **affinity** on a simple 5-level scale (Hide … Love) — the same
 * `interest` value (0..1) the `TopicScorer` reads. Each row shows an affinity
 * heat-bar and a 🔒 lock toggle that freezes automatic learning for that topic.
 * Changes persist to the portable PROFILE tier via `TopicStore`.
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
    showOverlay(this.dialog);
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
          <button type="submit" class="btn btn--soft">${escapeHtml(s.done)}</button>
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
      container.replaceChildren(el("p", "interests__empty", getStrings().interests.empty));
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
    const s = getStrings().interests;

    const row = document.createElement("div");
    row.className = "topic__row";
    if (node.id === this.selected) row.classList.add("topic__row--selected");
    row.style.paddingLeft = `${8 + depth * 16}px`;
    row.innerHTML = `
      <span class="topic__twisty">${expandable ? (isCollapsed ? "&#9656;" : "&#9662;") : ""}</span>
      <span class="topic__label">${escapeHtml(node.label)}</span>
      <span class="topic__df" title="${escapeHtml(plural(s.dfTitle, node.df))}">${escapeHtml(formatNumber(node.df))}</span>
      ${heatBar(node.interest)}
      <button type="button" class="topic__lock ${node.locked ? "is-locked" : ""}"
        aria-pressed="${node.locked}" title="${escapeHtml(node.locked ? s.unlock : s.lock)}">${node.locked ? "&#128274;" : "&#128275;"}</button>`;

    row.addEventListener("click", (e) => {
      // A click on the twisty toggles; anywhere else (bar the lock) selects.
      if (expandable && (e.target as HTMLElement).classList.contains("topic__twisty")) {
        this.toggle(node.id);
      } else {
        this.select(node.id);
      }
    });
    row.querySelector<HTMLButtonElement>(".topic__lock")?.addEventListener("click", (e) => {
      e.stopPropagation();
      this.setLock(node.id, !node.locked);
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

  /** The 5-level affinity picker for the currently selected node. */
  private renderEditor(): void {
    const s = getStrings().interests;
    const editor = this.editorEl();
    const node = this.selected ? this.tree[this.selected] : null;
    if (!node) {
      editor.replaceChildren(el("p", "interests__editor-empty", s.editorEmpty));
      return;
    }

    const parent = node.parents[0] ? this.tree[node.parents[0]] : null;
    const lineage = parent
      ? format(s.lineageRelative, { parent: `<strong>${escapeHtml(parent.label)}</strong>` })
      : isSeedRoot(node.id)
        ? escapeHtml(s.lineageTopLevel)
        : escapeHtml(s.lineageStandalone);

    const levels = getConfig().ui.interests.levels;
    const labels = levelLabels();
    const activeIdx = nearestLevel(node.interest, levels);
    const buttons = levels
      .map((u, i) => {
        const active = i === activeIdx ? " is-active" : "";
        return `<button type="button" class="interests__level${active}" data-u="${u}">${escapeHtml(labels[i] ?? String(u))}</button>`;
      })
      .join("");

    editor.innerHTML = `
      <div class="interests__editor-head">
        <span class="interests__editor-name">${escapeHtml(node.label)}</span>
        <span class="interests__editor-lineage">${lineage}</span>
      </div>
      ${node.locked ? `<p class="interests__locked-note">${escapeHtml(s.lockedNote)}</p>` : ""}
      <div class="interests__levels" role="group" aria-label="${escapeHtml(s.title)}">
        ${buttons}
      </div>`;

    editor.querySelectorAll<HTMLButtonElement>(".interests__level").forEach((btn) => {
      btn.addEventListener("click", () => this.setInterest(node.id, Number(btn.dataset["u"])));
    });
  }

  /** Update the in-memory node, refresh the row + editor, and persist. */
  private setInterest(id: TopicId, value: number): void {
    const node = this.tree[id];
    if (!node || Number.isNaN(value)) return;
    node.interest = value;
    this.renderTree();
    this.renderEditor();
    this.opts.onChangeInterest(id, value);
  }

  /** Toggle the learning lock, refresh, and persist. */
  private setLock(id: TopicId, locked: boolean): void {
    const node = this.tree[id];
    if (!node) return;
    node.locked = locked;
    this.renderTree();
    if (this.selected === id) this.renderEditor();
    this.opts.onToggleLock(id, locked);
  }
}

/** Sort by document frequency desc, then label — keeps busy topics on top. */
function byUsefulness(a: TopicNode, b: TopicNode): number {
  if (b.df !== a.df) return b.df - a.df;
  return a.label.localeCompare(b.label);
}

/** The affinity-level labels, low → high, matching `ui.interests.levels`. */
function levelLabels(): string[] {
  const s = getStrings().interests;
  return [s.levelHide, s.levelLess, s.levelNeutral, s.levelMore, s.levelLove];
}

/** Index of the configured level nearest to `u`. */
function nearestLevel(u: number, levels: number[]): number {
  let best = 0;
  let bestDist = Infinity;
  levels.forEach((v, i) => {
    const d = Math.abs(v - u);
    if (d < bestDist) {
      bestDist = d;
      best = i;
    }
  });
  return best;
}

/** A small affinity heat-bar for the signed −1..1 scale, tinted toward
 *  like/dislike; the fill maps −1→0% … +1→100%. */
function heatBar(a: number): string {
  const clamped = Math.min(1, Math.max(-1, a));
  const share = (clamped + 1) / 2;
  const pct = Math.round(share * 100);
  const { heatToneThreshold: t } = getConfig().ui.interests;
  const tone = clamped >= t ? "up" : clamped <= -t ? "down" : "mid";
  const title = format(getStrings().interests.heatTitle, { value: formatPercent(share) });
  return `<span class="topic__heat topic__heat--${tone}" title="${escapeHtml(title)}"><span class="topic__heat-fill" style="width:${pct}%"></span></span>`;
}
