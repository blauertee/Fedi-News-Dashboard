import type { SavedStory } from "../app/SavedStore.js";
import type { ReadRecord } from "../app/ReadHistoryStore.js";
import { storyTime } from "./frontPageModel.js";
import { format, getStrings } from "../lang/Strings.js";
import { httpUrl } from "../util/url.js";
import { arrowTarget, button, el, link } from "./dom.js";
import { createDialog, type DialogParts } from "./dialog.js";
import { showOverlay } from "./overlays.js";

export interface SavedDialogOptions {
  loadSaved(): Promise<SavedStory[]>;
  loadRead(): Promise<ReadRecord[]>;
  onOpen(url: string): void;
  onRemove(url: string): Promise<void>;
}

type Tab = "saved" | "read";

/** "Saved" and "Recently read": two lists of links. Read from storage each time it opens. */
export class SavedDialog {
  private readonly parts: DialogParts;
  private readonly tabs: Record<Tab, HTMLButtonElement>;
  private readonly panels: Record<Tab, HTMLElement> = { saved: el("div", ""), read: el("div", "") };

  constructor(
    root: HTMLElement,
    private readonly opts: SavedDialogOptions,
  ) {
    const s = getStrings().saved;
    this.parts = createDialog(root, "saved-dialog", s.title, "l");
    const row = el("div", "pills");
    row.setAttribute("role", "tablist");
    const tab = (id: Tab, label: string): HTMLButtonElement => {
      const b = button("tab", label, () => this.select(id));
      b.id = `saved-tab-${id}`;
      b.setAttribute("role", "tab");
      b.setAttribute("aria-controls", `saved-panel-${id}`);
      b.dataset["label"] = label;
      const panel = this.panels[id];
      panel.id = `saved-panel-${id}`;
      panel.setAttribute("role", "tabpanel");
      panel.setAttribute("aria-labelledby", b.id);
      return b;
    };
    this.tabs = { saved: tab("saved", s.tabSaved), read: tab("read", s.tabRead) };
    row.append(this.tabs.saved, this.tabs.read);
    row.addEventListener("keydown", (e) => {
      const to = arrowTarget(e.key, [this.tabs.saved, this.tabs.read], document.activeElement as HTMLButtonElement);
      if (!to) return;
      e.preventDefault();
      to.click();
      to.focus();
    });
    this.parts.body.append(row, this.panels.saved, this.panels.read);
  }

  async open(): Promise<void> {
    await this.refresh();
    this.select("saved");
    showOverlay(this.parts.dialog);
  }

  private select(id: Tab): void {
    for (const t of ["saved", "read"] as const) {
      this.tabs[t].setAttribute("aria-selected", String(t === id));
      this.tabs[t].tabIndex = t === id ? 0 : -1;
      this.panels[t].hidden = t !== id;
    }
  }

  private async refresh(): Promise<void> {
    const s = getStrings().saved;
    const [saved, read] = await Promise.all([this.opts.loadSaved(), this.opts.loadRead()]);
    this.panels.saved.replaceChildren(
      saved.length === 0 ? el("p", "hint", s.emptySaved) : this.list(saved, true),
    );
    this.panels.read.replaceChildren(
      read.length === 0 ? el("p", "hint", s.emptyRead) : this.list(read, false),
    );
  }

  private list(stories: readonly (SavedStory | ReadRecord)[], removable: boolean): HTMLElement {
    const s = getStrings().saved;
    const now = Date.now();
    const list = el("ul", "rows");
    for (const story of stories) {
      const href = httpUrl(story.url);
      if (!href) continue;
      const li = el("li", "");
      const a = link("rows__main", href, () => this.opts.onOpen(story.url));
      const time = storyTime(story.publishedAt, now);
      a.append(el("small", "", time ? `${story.outlet} · ${time}` : story.outlet), story.title);
      li.append(a);
      if (removable) {
        const remove = button("act", s.remove, () => {
          void this.opts.onRemove(story.url).then(() => this.refresh());
          // The row goes; the next thing to do is the next row, or the tab above.
          (li.nextElementSibling ?? li.previousElementSibling)?.querySelector("a")?.focus();
        });
        remove.setAttribute("aria-label", format(s.removeLabel, { title: story.title }));
        li.append(remove);
      }
      list.append(li);
    }
    return list;
  }
}
