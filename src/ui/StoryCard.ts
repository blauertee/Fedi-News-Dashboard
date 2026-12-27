import type { StorySnapshot } from "./editionPage.js";
import type { Readout } from "../explain/readout.js";
import { alsoAt, isOldStory, storyTime } from "./frontPageModel.js";
import { getConfig } from "../config/Config.js";
import { format, formatDuration, getStrings } from "../lang/Strings.js";
import { httpUrl } from "../util/url.js";
import { arrowTarget, button, el, link } from "./dom.js";
import { icon } from "./icons.js";
import { readoutButton } from "./StoryReadout.js";

/** `lead`: the view's larger story. `item`: one of the two-column rows. `text`: a follow-up, or one a hashtag brought, without a picture. */
export type StoryForm = "lead" | "item" | "text";
export type SteerAction = "more" | "less" | "block" | "why";

export interface StoryActions {
  /** The article (or another outlet's on the same event) was clicked. */
  onOpen(story: StorySnapshot, url: string): void;
  /** The browser has opened it by itself (middle button, Ctrl): it counts as read. */
  onSeen(story: StorySnapshot): void;
  /** Play the story's video in the app. */
  onPlay(story: StorySnapshot, card: StoryCard): void;
  onPlayAll(): void;
  /** Whether the story's video plays in the app here; else a click opens its site. */
  canPlay(story: StorySnapshot): boolean;
  onSave(story: StorySnapshot, saved: boolean): void;
  onSteer(action: SteerAction, story: StorySnapshot, card: StoryCard): void;
  /** Its picture couldn't be loaded, or is too small to be one. */
  onNoPicture(story: StorySnapshot): void;
  /** Whether that is known already. */
  hasPicture(story: StorySnapshot): boolean;
  /** A menu opens: nothing may lie over it. */
  onMenu(): void;
  /** Simple mode: the menu without "More like this", its button without a word. */
  simple: boolean;
  /** "Explain the ranking" is on: the story's key numbers, on its picture; null where there is nothing to tell. */
  readoutOf(story: StorySnapshot): Readout | null;
}

/**
 * One story, in every form the page has. Its box never changes once drawn: being
 * read is a colour and a tick whose place was always reserved, "Saved" is as wide
 * as "Save", a dismissed story leaves a stub of exactly its height, a picture that
 * doesn't come leaves its room for as long as the page stands. Only "Also in …" opens
 * in place, as the last line: it moves what is below, never itself or the actions.
 *
 * The headline is a real link; the picture leads to the same place but is hidden
 * from keyboard and screen reader, who would meet every story twice.
 */
export class StoryCard {
  readonly element: HTMLElement;
  private readonly saveButton: HTMLButtonElement;
  private readonly menuButton: HTMLButtonElement;
  private readonly readout: HTMLButtonElement | null = null;
  private stub: HTMLElement | null = null;

  constructor(
    readonly story: StorySnapshot,
    readonly form: StoryForm,
    editionAt: number,
    private readonly actions: StoryActions,
    /** Among the videos: every story there is one, also an article with a clip. */
    private readonly watching = false,
  ) {
    const s = getStrings().story;
    this.element = el("article", `story ${form}`);
    this.element.dataset["url"] = story.url;
    const text = el("div", "story__text");
    const pic = form === "text" ? null : this.picture();
    if (pic) this.element.append(pic);
    else this.element.classList.add("no-pic");
    this.element.append(text);

    const meta = this.meta(editionAt);
    if (story.follows !== undefined) {
      text.append(el("p", "was", format(getStrings().overview.youRead, { title: story.follows })), this.title(), meta);
    } else text.append(meta, this.title());
    if (form === "lead" && story.description.trim()) text.append(el("p", "teaser", story.description.trim()));
    if (form === "lead" && this.plays) text.append(this.watch());

    const acts = el("div", "acts");
    this.saveButton = button("act save", "", () => {
      const saved = !this.element.classList.contains("is-saved");
      this.setSaved(saved);
      this.actions.onSave(this.story, saved);
    });
    const word = el("span", "save__word", s.save);
    word.dataset["other"] = s.saved;
    this.saveButton.append(icon("save"), word);
    this.setSaved(false);
    const more = el("span", "more");
    this.menuButton = button("act", "", () => (this.menuButton.getAttribute("aria-expanded") === "true" ? closeMenu() : this.openMenu()));
    this.menuButton.append(icon("dots"));
    if (!actions.simple) this.menuButton.append(el("span", "act__word", s.options));
    this.menuButton.setAttribute("aria-haspopup", "menu");
    this.menuButton.setAttribute("aria-expanded", "false");
    this.menuButton.setAttribute("aria-label", s.options); // the word itself isn't there in simple mode, nor on narrow pages
    this.menuButton.setAttribute("aria-description", story.title);
    more.append(this.menuButton);
    const done = el("span", "done");
    done.append(icon("check"), s.read);
    acts.append(this.saveButton, more, done);
    text.append(acts);
    if (story.members.length > 0) text.append(this.also(editionAt));
    const readout = actions.readoutOf(story);
    if (!readout) return;
    // Beside the picture, not in it: that is a link, and hidden from the keyboard. On it by its styles alone.
    this.readout = readoutButton(readout, form === "lead", () => this.actions.onSteer("why", this.story, this));
    this.readout.setAttribute("aria-description", story.title);
    this.element.classList.add("explains");
    if (!pic) {
      meta.after(this.readout);
      return;
    }
    this.readout.classList.add("readout--on-pic");
    if (pic.querySelector(".length")) this.readout.classList.add("readout--short"); // the length stands below it
    this.element.append(this.readout);
  }

  setRead(): void {
    this.element.classList.add("is-read");
  }

  setSaved(saved: boolean): void {
    const s = getStrings().story;
    this.element.classList.toggle("is-saved", saved);
    const word = this.saveButton.querySelector<HTMLElement>(".save__word")!;
    word.textContent = saved ? s.saved : s.save;
    word.dataset["other"] = saved ? s.save : s.saved;
    this.saveButton.setAttribute("aria-pressed", String(saved));
    this.saveButton.setAttribute("aria-label", format(saved ? s.savedLabel : s.saveLabel, { title: this.story.title }));
  }

  /** Put a stub of the same height in the story's place, with the way back. */
  hide(onUndo: () => void, focus = true): void {
    const s = getStrings().story;
    const { height } = this.element.getBoundingClientRect();
    const stub = el("div", "stub on-fill");
    stub.style.height = `${height}px`;
    const undo = button("btn btn--text", s.undo, onUndo);
    undo.setAttribute("aria-label", format(s.undoLabel, { title: this.story.title }));
    stub.append(el("p", "", s.hidden), undo);
    this.element.hidden = true;
    this.element.after(stub);
    this.stub = stub;
    if (focus) undo.focus({ preventScroll: true });
  }

  /** The story is back where it was. */
  unhide(): void {
    this.stub?.remove();
    this.stub = null;
    this.element.hidden = false;
    this.menuButton.focus({ preventScroll: true });
  }

  get isHidden(): boolean {
    return this.stub !== null;
  }

  private get plays(): boolean {
    return this.isVideo && this.story.video !== undefined && this.actions.canPlay(this.story);
  }

  /** An article that embeds a clip is a story to read — except where one came to watch. */
  private get isVideo(): boolean {
    return this.story.kind === "video" || this.watching;
  }

  /** What a click on the story does: watch the video here, or open the article (or a video we can't play). */
  private readonly go = (): void => {
    if (this.plays) this.actions.onPlay(this.story, this);
    else this.actions.onOpen(this.story, this.story.url);
  };
  private readonly seen = (): void => this.actions.onSeen(this.story);

  private title(): HTMLElement {
    const { title, url, video } = this.story;
    const s = getStrings();
    const h = el("h2", "title");
    const href = httpUrl(url);
    if (!href) {
      h.textContent = title;
      return h;
    }
    const a = link("", href, this.go, this.seen);
    a.append(...unbroken(title));
    if (this.plays) {
      const duration = video?.durationSec ? format(s.video.minutes, { duration: formatDuration(video.durationSec) }) : "";
      a.setAttribute("aria-label", duration ? format(s.story.playLabel, { title, duration }) : format(s.story.playLabelPlain, { title }));
    }
    h.append(a);
    return h;
  }

  private meta(editionAt: number): HTMLElement {
    const { outlet, publishedAt, flags } = this.story;
    const s = getStrings().story.flag;
    const p = el("p", "meta");
    p.append(el("span", "meta__src", outlet));
    const time = storyTime(publishedAt, editionAt);
    // Nobody is to take an article from last year for today's news.
    if (time) p.append(" ", el("span", isOldStory(publishedAt, editionAt) ? "meta__flag" : "", time));
    // The length stands on the picture; without one it stands here.
    const { video } = this.story;
    if (this.plays && video?.durationSec && !this.hasPicture) {
      p.append(" ", el("span", "", format(getStrings().video.minutes, { duration: formatDuration(video.durationSec) })));
    }
    const { viaTag } = this.story;
    if (viaTag) p.append(" ", el("span", "meta__via", format(getStrings().overview.viaTag, { tag: viaTag })));
    const flag = flags?.satire ? s.satire : flags?.opinion ? s.opinion : flags?.paywalled ? s.paywalled : null;
    if (flag) p.append(" ", el("span", "meta__flag", flag));
    return p;
  }

  private get hasPicture(): boolean {
    const { imageUrl } = this.story;
    return this.form !== "text" && imageUrl !== null && httpUrl(imageUrl) !== null && this.actions.hasPicture(this.story);
  }

  /** The picture at its fixed ratio — or null, and the text takes its place. */
  private picture(): HTMLElement | null {
    const { imageUrl, url, video } = this.story;
    const src = imageUrl ? httpUrl(imageUrl) : null;
    const href = httpUrl(url);
    if (!src || !href || !this.hasPicture) return null;
    const pic = link("pic", href, this.go, this.seen);
    pic.tabIndex = -1;
    pic.setAttribute("aria-hidden", "true");
    const img = el("img", "");
    img.alt = "";
    img.decoding = "async";
    img.referrerPolicy = "no-referrer";
    img.width = 16;
    img.height = 9;
    if (this.form === "lead") img.fetchPriority = "high";
    else img.loading = "lazy";
    img.addEventListener("error", () => this.dropPicture(pic));
    img.addEventListener("load", () => {
      if (img.naturalWidth < getConfig().ui.story.minPictureWidthPx) this.dropPicture(pic);
    });
    img.src = src;
    pic.append(img);
    if (this.isVideo) {
      const length = el("span", "length");
      if (this.plays) length.append(icon("play"));
      if (video?.durationSec) length.append(formatDuration(video.durationSec));
      if (length.hasChildNodes()) pic.append(length);
    }
    return pic;
  }

  /**
   * The picture didn't come. The page stands already, so nothing may move: a small
   * story keeps its height, the larger one its box, as a quiet surface — so does a small
   * one with a read-out on it, and a video's length. The next time the page is drawn the
   * text has the whole width.
   */
  private dropPicture(pic: HTMLElement): void {
    this.actions.onNoPicture(this.story);
    if (this.readout) return pic.querySelector("img")?.remove();
    if (this.form === "lead") {
      pic.replaceChildren();
      return;
    }
    this.element.style.minHeight = `${this.element.getBoundingClientRect().height}px`;
    pic.remove();
    this.element.classList.add("no-pic");
  }

  private watch(): HTMLElement {
    const s = getStrings().video;
    const row = el("div", "watch");
    const play = button("btn", "", () => this.actions.onPlay(this.story, this));
    play.append(icon("play"), s.watch);
    row.append(play);
    if (this.watching) {
      const all = button("btn btn--soft watch__all", s.playAll, () => this.actions.onPlayAll());
      row.append(all);
    }
    return row;
  }

  private also(editionAt: number): HTMLElement {
    const { members } = this.story;
    const box = el("div", "also");
    const list = el("ul", "");
    list.hidden = true;
    const show = (on: boolean): void => {
      list.hidden = !on;
      toggle.setAttribute("aria-expanded", String(on));
    };
    const toggle = button("also__btn", "", () => show(list.hidden === true));
    box.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || list.hidden) return;
      show(false);
      toggle.focus({ preventScroll: true });
    });
    toggle.setAttribute("aria-expanded", "false");
    toggle.append(el("span", "", alsoAt(members.map((m) => m.outlet))), icon("down", true));
    for (const m of members) {
      const href = httpUrl(m.url);
      if (!href) continue;
      const a = link("", href, () => this.actions.onOpen(this.story, m.url), this.seen);
      const time = storyTime(m.publishedAt, editionAt);
      a.append(el("span", "", time ? `${m.outlet} · ${time}` : m.outlet), m.title);
      const li = el("li", "");
      li.append(a);
      list.append(li);
    }
    box.append(toggle, list);
    return box;
  }

  private openMenu(): void {
    closeMenu();
    this.actions.onMenu();
    const s = getStrings().story.menu;
    const menu = el("div", "pop menu");
    menu.setAttribute("role", "menu");
    const entries: [SteerAction, string][] = [
      ...(this.actions.simple ? [] : ([["more", s.more]] as [SteerAction, string][])),
      ["less", s.less],
      ["block", format(s.block, { outlet: this.story.outlet })],
      ["why", s.why],
    ];
    const items = entries.map(([action, label]) => {
      const item = button("", label, () => {
        closeMenu(true);
        this.actions.onSteer(action, this.story, this);
      });
      item.setAttribute("role", "menuitem");
      item.dataset["action"] = action;
      return item;
    });
    menu.append(...items);
    this.menuButton.after(menu);
    this.menuButton.setAttribute("aria-expanded", "true");
    placeMenu(menu);

    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape" || e.key === "Tab") {
        closeMenu(true);
        if (e.key === "Escape") e.preventDefault();
        return;
      }
      const to = arrowTarget(e.key, items, document.activeElement as HTMLButtonElement);
      if (!to) return;
      e.preventDefault();
      to.focus();
    };
    const onPointer = (e: Event): void => {
      if (!this.menuButton.parentElement!.contains(e.target as Node)) closeMenu();
    };
    const from = window.scrollY;
    const onScroll = (): void => {
      if (Math.abs(window.scrollY - from) > getConfig().ui.story.menuCloseOnScrollPx) closeMenu();
    };
    menu.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer, true);
    window.addEventListener("scroll", onScroll, { passive: true });
    open = {
      close: (refocus) => {
        document.removeEventListener("pointerdown", onPointer, true);
        window.removeEventListener("scroll", onScroll);
        this.menuButton.setAttribute("aria-expanded", "false");
        menu.remove();
        if (refocus) this.menuButton.focus({ preventScroll: true });
      },
    };
    items[0]?.focus({ preventScroll: true });
  }
}

/** The one open menu on the page. */
let open: { close(refocus: boolean): void } | null = null;

/** Whether there was one. */
export function closeMenu(refocus = false): boolean {
  const was = open;
  open = null;
  was?.close(refocus);
  return was !== null;
}

/** Below the button; near the lower edge beside it instead, so the headline stays readable. */
function placeMenu(menu: HTMLElement): void {
  const margin = getConfig().ui.story.menuMarginPx;
  // What a phone's bars and camera take at the edges is the page's padding.
  const app = menu.closest(".app");
  const { paddingRight = "0", paddingBottom = "0" } = app ? getComputedStyle(app) : {};
  // Not the window's own size: a phone's grows for the moment the menu hangs over its edge.
  const { clientWidth, clientHeight } = document.documentElement;
  const bottom = clientHeight - parseFloat(paddingBottom);
  const over = menu.getBoundingClientRect().bottom + margin - bottom;
  if (over > 0) {
    menu.classList.add("menu--beside");
    menu.style.top = "0";
    menu.style.top = `${-Math.max(0, menu.getBoundingClientRect().bottom + margin - bottom)}px`;
  }
  const wide = menu.getBoundingClientRect().right + margin - (clientWidth - parseFloat(paddingRight));
  if (wide > 0) menu.style.left = `${menu.offsetLeft - wide}px`;
}

/** A headline whose short compounds ("US-Militär", "ISS-Crew") stay on one line, and in which no dash opens one. */
function unbroken(title: string): (string | HTMLElement)[] {
  return title
    .replace(/ ([-–—]) /g, "\u00a0$1 ")
    .split(/((?<![\p{L}-])\p{Lu}{2,3}-\p{L}{2,9}(?![\p{L}-]))/u)
    .map((part, i) => (i % 2 === 1 ? el("span", "nb", part) : part))
    .filter((part) => part !== "");
}
