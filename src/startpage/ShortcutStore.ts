import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import { SHORTCUTS } from "../platform/storage/keys.js";
import { getConfig } from "../config/Config.js";
import { createLogger } from "../util/log.js";
import { tidyText } from "./text.js";
import {
  checkShortcutUrl,
  isShortcutList,
  tidySymbol,
  type Shortcut,
  type ShortcutInput,
  type ShortcutProblem,
} from "./shortcuts.js";

const log = createLogger("shortcuts");

const { key: KEY, rev: REVISION } = SHORTCUTS;

/** The new list, or why nothing changed. */
export type ShortcutResult = { ok: true; list: Shortcut[]; id: string } | { ok: false; problem: ShortcutProblem };

/**
 * "My pages", persisted in the PROFILE tier (exported with the settings file).
 * Every change is checked, reads the stored list first (another tab may have
 * changed it) and runs after the previous one. The site icon is optional
 * decoration: a shortcut is saved at once, `setIcon` adds the picture when it
 * arrives (`SiteIcon.ts`).
 */
export class ShortcutStore {
  private chain: Promise<unknown> = Promise.resolve();

  constructor(private readonly storage: StorageFacade) {}

  /** The shortcuts in display order. */
  async list(): Promise<Shortcut[]> {
    const stored = await this.storage.get<unknown>("PROFILE", KEY, REVISION);
    // Written by us, checked anyway: these become links on the start page.
    return isShortcutList(stored) ? stored : [];
  }

  add(input: ShortcutInput): Promise<ShortcutResult> {
    return this.change((list) => {
      if (list.length >= getConfig().startPage.shortcuts.maxShortcuts) return "full";
      const checked = this.check(input, list);
      if (typeof checked === "string") return checked;
      const id = newId();
      return { list: [...list, { id, ...checked }], id };
    });
  }

  /** Replace a shortcut's label, address and symbol; its icon is dropped when the site changes. */
  update(id: string, input: ShortcutInput): Promise<ShortcutResult> {
    return this.change((list) => {
      const old = list.find((s) => s.id === id);
      if (!old) return "gone";
      const checked = this.check(input, list.filter((s) => s !== old));
      if (typeof checked === "string") return checked;
      const keepIcon = old.icon && new URL(old.url).host === new URL(checked.url).host;
      const next: Shortcut = { id, ...checked, ...(keepIcon ? { icon: old.icon } : {}) };
      return { list: list.map((s) => (s === old ? next : s)), id };
    });
  }

  remove(id: string): Promise<ShortcutResult> {
    return this.change((list) => {
      if (!list.some((s) => s.id === id)) return "gone";
      return { list: list.filter((s) => s.id !== id), id };
    });
  }

  /** Move a shortcut to position `index` (clamped to the list). */
  move(id: string, index: number): Promise<ShortcutResult> {
    return this.change((list) => {
      const item = list.find((s) => s.id === id);
      if (!item) return "gone";
      const rest = list.filter((s) => s !== item);
      rest.splice(Math.max(0, Math.min(rest.length, Math.trunc(index))), 0, item);
      return { list: rest, id };
    });
  }

  /** Attach the site's icon — unless the address changed while it was fetched. */
  setIcon(id: string, url: string, icon: string): Promise<ShortcutResult> {
    return this.change((list) => {
      const item = list.find((s) => s.id === id && s.url === url);
      return item ? { list: list.map((s) => (s === item ? { ...s, icon } : s)), id } : "gone";
    });
  }

  private check(input: ShortcutInput, others: Shortcut[]): Omit<Shortcut, "id" | "icon"> | ShortcutProblem {
    const url = checkShortcutUrl(input.url);
    if (!url.ok) return url.problem;
    const label = tidyText(input.label, getConfig().startPage.shortcuts.maxLabelChars);
    if (!label) return "noLabel";
    if (others.some((s) => s.url === url.url)) return "duplicate";
    const symbol = tidySymbol(input.symbol);
    return { label, url: url.url, ...(symbol ? { symbol } : {}) };
  }

  private change(
    edit: (list: Shortcut[]) => { list: Shortcut[]; id: string } | ShortcutProblem,
  ): Promise<ShortcutResult> {
    const run = this.chain.then(async (): Promise<ShortcutResult> => {
      const result = edit(await this.list());
      if (typeof result === "string") return { ok: false, problem: result };
      await this.storage.set("PROFILE", KEY, result.list, REVISION);
      log.info("shortcuts saved", { count: result.list.length });
      return { ok: true, ...result };
    });
    this.chain = run.catch(() => undefined);
    return run;
  }
}

function newId(): string {
  const [n] = crypto.getRandomValues(new Uint32Array(1));
  return `s${Date.now().toString(36)}-${n!.toString(36)}`;
}
