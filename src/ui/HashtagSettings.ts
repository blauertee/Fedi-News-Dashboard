import type { HashtagState } from "../hashtags/state.js";
import { getStrings, format } from "../lang/Strings.js";
import { button, el } from "./dom.js";
import { settingRow, toggleRow } from "./formParts.js";
import { problemText, reasonText } from "./hashtagText.js";

/** What the settings and the setup can change; each answers with the state as it is then. */
export interface HashtagActions {
  onHashtags(on: boolean): Promise<HashtagState>;
  /** Stop following one, optionally for good. */
  onStopHashtag(tag: string, never: boolean): Promise<HashtagState>;
  onStopAllHashtags(): Promise<HashtagState>;
  onAllowHashtag(tag: string): Promise<HashtagState>;
  /** The sign-in that grants the permission to follow. */
  onAllowFollowing(): void;
}

/**
 * "Follow topics automatically" on the page "Topics": the switch, what is followed and
 * why, and the ways to stop it. Drawn anew after each change, in its place.
 */
export class HashtagSettings {
  readonly element = el("div", "hashtags");

  constructor(
    private state: HashtagState,
    private readonly actions: HashtagActions,
    private readonly onChange: (state: HashtagState) => void,
  ) {
    this.draw();
  }

  private draw(): void {
    const s = getStrings().hashtags;
    const { enabled, problem, never } = this.state;
    const parts = [toggleRow("settings-hashtags", s.label, s.hint, enabled, (on) => this.change(this.actions.onHashtags(on)))];
    if (enabled && problem) {
      const allow = button("btn btn--soft", getStrings().discover.permissionButton, () => this.actions.onAllowFollowing());
      allow.id = "settings-hashtags-allow";
      const row = settingRow(problemText(problem), "", problem === "permission" ? allow : null);
      row.classList.add("hashtags__problem");
      parts.push(row);
    }
    if (enabled || this.state.tags.length + never.length > 0) parts.push(settingRow(s.list, "", this.list(), true));
    this.element.replaceChildren(...parts);
  }

  private list(): HTMLElement {
    const s = getStrings().hashtags;
    const { tags, never } = this.state;
    const list = el("ul", "names");
    list.id = "settings-hashtag-list";
    list.tabIndex = -1;
    const act = (label: string, of: string, name: string, work: () => Promise<HashtagState>): HTMLElement => {
      const b = button("btn btn--text", label, () => this.change(work(), list));
      b.setAttribute("aria-label", format(of, { tag: name }));
      return b;
    };
    const row = (name: string, note: string, buttons: HTMLElement[]): HTMLElement => {
      const li = el("li", "");
      const text = el("span", "", `#${name}`);
      if (note) text.append(el("small", "", note));
      const group = el("div", "names__do"); // on a phone they go below the name together
      group.append(...buttons);
      li.append(text, ...(buttons.length > 0 ? [group] : []));
      return li;
    };
    const active = tags.filter((t) => t.status !== "leaving");
    list.append(
      ...active.map((t) =>
        row(t.name, reasonText(t.reason), [
          act(s.stop, s.stopLabel, t.name, () => this.actions.onStopHashtag(t.tag, false)),
          act(s.never, s.neverLabel, t.name, () => this.actions.onStopHashtag(t.tag, true)),
        ]),
      ),
      ...tags.filter((t) => t.status === "leaving").map((t) => row(t.name, s.leaving, [])),
      ...never.map((tag) => row(tag, s.neverNote, [act(s.allowAgain, s.allowAgainLabel, tag, () => this.actions.onAllowHashtag(tag))])),
    );
    if (!list.hasChildNodes()) list.append(el("li", "names__none", s.none));
    if (active.length > 1) {
      const all = button("btn btn--soft", s.stopAll, () => this.change(this.actions.onStopAllHashtags(), list));
      all.id = "settings-hashtags-stop";
      const li = el("li", "names__all");
      li.append(all);
      list.append(li);
    }
    return list;
  }

  /** Nothing can be pressed twice while a change is on its way; then the focus is where it was, as far as that still exists. */
  private change(work: Promise<HashtagState>, from?: HTMLElement): void {
    for (const b of this.element.querySelectorAll<HTMLButtonElement | HTMLInputElement>("button, input")) b.disabled = true;
    void work.then((state) => {
      this.state = state;
      this.onChange(state);
      this.draw();
      if (this.element.offsetParent === null) return;
      this.element.querySelector<HTMLElement>(from ? "#settings-hashtag-list" : "#settings-hashtags")?.focus();
    });
  }
}
