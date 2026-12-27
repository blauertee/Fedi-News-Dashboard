import { isPassing, type ReadingProblem, type ReadingResult } from "../reader/ArticleReader.js";
import type { LeadPicture, ReadableArticle } from "../reader/extract.js";
import { getConfig } from "../config/Config.js";
import { format, getStrings } from "../lang/Strings.js";
import { httpUrl } from "../util/url.js";
import { articleDom, articlePicture } from "./articleDom.js";
import { button, el, link } from "./dom.js";
import { storyTime } from "./frontPageModel.js";
import { icon } from "./icons.js";
import { showOverlay } from "./overlays.js";
import { hideWhileReading, holdPlace, readTo, returnTo, type ReadTo } from "./phone.js";

/** An article as the page knows it, before its own page is read. */
export interface KnownArticle {
  url: string;
  /** "" where nothing but the address is known. */
  title: string;
  outlet: string;
  /** ISO time; "" if unknown. */
  publishedAt: string;
}

/** …and what the page knows around it. */
export interface ArticleContext extends KnownArticle {
  teaser: string;
  imageUrl: string | null;
  isSaved: boolean;
  /** Title of the story read earlier that this one continues. */
  follows?: string;
  /** What other outlets have on the same event. */
  also: KnownArticle[];
  /** What happened next. */
  followUps: KnownArticle[];
}

export interface ReadingViewOptions {
  /** Reads the article; asks its publisher, at most once per article and session. */
  read(url: string): Promise<ReadingResult>;
  about(url: string): Promise<ArticleContext>;
  /** Out of the app. */
  onOpenExternal(url: string): void;
  /** Another article was chosen from the lists below this one. */
  onOpen(url: string): void;
  onSave(article: KnownArticle, saved: boolean): void;
  /** The text size chosen last: a place in `reader.view.textSizes`. */
  textSize(): Promise<number>;
  onTextSize(size: number): void;
}

/**
 * An article in the app itself: outlet and time, headline, picture, text, in one column of a
 * comfortable width. A slim bar has the way back, the way to the browser, "Save" and the text
 * size; on a phone held sideways it goes while one reads on. Below the text stands what the page
 * has around the story: other outlets' reports, what happened next.
 *
 * Headline, outlet and picture are there at once, as the page has them; the text follows. If it
 * can't be shown, one sentence says why, over a button to the browser — never an empty page.
 * It is a window like the page's others (`overlays`), so Back closes it; an article opened
 * from another one leads back to that first (`back`), to where it was left.
 */
export class ReadingView {
  private readonly dialog = el("dialog", "reading");
  private readonly bar = el("div", "reading__bar");
  private readonly scroller = el("div", "reading__scroll");
  private readonly page = el("article", "reading__page");
  private readonly saveButton: HTMLButtonElement;
  private readonly sizeButton: HTMLButtonElement;
  private size = 0;
  private context: ArticleContext | null = null;
  /** The articles this one was opened from, the first at the start, and how far each was read. */
  private before: { url: string; at: ReadTo | null }[] = [];
  /** Bumped with every article: what a slow one still brings is of no interest any more. */
  private turn = 0;

  constructor(root: HTMLElement, private readonly opts: ReadingViewOptions) {
    const s = getStrings();
    this.dialog.setAttribute("aria-label", s.reading.label);
    const back = button("act reading__back", "", () => this.back());
    back.append(icon("left"), el("span", "", s.reading.back));
    this.sizeButton = button("act reading__size", "", () => this.setSize((this.size + 1) % getConfig().reader.view.textSizes.length, true));
    this.sizeButton.append(icon("letters"));
    this.saveButton = button("act reading__save", "", () => this.toggleSaved());
    this.saveButton.append(icon("save"));
    const out = button("act reading__out", "", () => this.toBrowser());
    out.setAttribute("aria-label", s.reading.openBrowser);
    out.append(el("span", "reading__long", s.reading.openBrowser), el("span", "reading__short", s.reading.openBrowserShort), icon("out", true));
    this.bar.append(back, this.sizeButton, this.saveButton, out);
    this.scroller.tabIndex = -1; // so that the arrow keys scroll the text straight away
    this.scroller.append(this.page);
    this.dialog.append(this.bar, this.scroller);
    root.append(this.dialog);
    this.dialog.addEventListener("close", () => {
      this.turn++;
      this.before = [];
      this.context = null;
      this.page.replaceChildren(); // its pictures needn't go on loading
    });
    hideWhileReading(this.scroller, [this.bar]);
    holdPlace(this.scroller, this.bar, () => this.pieces());
  }

  private pieces(): Iterable<Element> {
    return this.page.querySelectorAll(".reading__title, .reading__lead, .reading__text > *, .reading__more");
  }

  get isOpen(): boolean {
    return this.dialog.open;
  }

  /** Show the article at `url` — over the one that is open, if there is one, to be gone back to. */
  async show(url: string): Promise<void> {
    if (this.dialog.open && this.context) this.before.push({ url: this.context.url, at: readTo(this.scroller, this.pieces()) });
    await this.load(url);
  }

  /** To the article this one was opened from, or out of the view. */
  back(): void {
    const last = this.before.pop();
    if (last) void this.load(last.url, last.at);
    else this.dialog.close();
  }

  private async load(url: string, at: ReadTo | null = null): Promise<void> {
    const turn = ++this.turn;
    const [about, size] = await Promise.all([this.opts.about(url), this.opts.textSize().catch(() => this.size)]);
    if (turn !== this.turn) return;
    this.context = about;
    this.setSize(size);
    this.syncSaved();
    this.page.lang = "";
    this.page.dir = "";
    this.page.replaceChildren(...this.head(about, null), this.waiting(about));
    this.page.setAttribute("aria-busy", "true");
    if (!this.dialog.open) showOverlay(this.dialog);
    this.scroller.scrollTop = 0;
    this.scroller.focus({ preventScroll: true });

    const result = await this.opts.read(url);
    if (turn !== this.turn) return;
    this.page.removeAttribute("aria-busy");
    if (result.ok) this.draw(about, result.article);
    else this.page.replaceChildren(...this.head(about, null), this.problem(result.why), ...this.around(about));
    // Unless it took long enough for somebody to have moved on by themselves.
    if (at && this.scroller.scrollTop === 0) returnTo(this.scroller, this.pieces(), at);
  }

  private draw(about: ArticleContext, article: ReadableArticle): void {
    this.page.lang = article.lang;
    this.page.dir = article.isRightToLeft ? "rtl" : "";
    const text = el("div", "reading__text");
    if (article.byline) text.append(el("p", "reading__byline", article.byline));
    text.append(...articleDom(article.content, (href) => this.opts.onOpenExternal(href)));
    const known = about.title ? about : { ...about, title: article.title };
    this.page.replaceChildren(...this.head(known, article.lead), text, this.source(), ...this.around(about));
  }

  // ---- the parts --------------------------------------------------------------------------

  /** Outlet and time, headline, picture: the article's own with its caption, else the one the page showed. */
  private head(about: ArticleContext, own: LeadPicture | null): HTMLElement[] {
    const head = el("header", "reading__head");
    const words = el("div", "reading__words");
    if (about.follows !== undefined) words.append(el("p", "was", format(getStrings().overview.youRead, { title: about.follows })));
    const meta = el("p", "meta");
    meta.append(el("span", "meta__src", about.outlet));
    const time = about.publishedAt ? storyTime(about.publishedAt, Date.now()) : "";
    if (time) meta.append(" ", el("span", "", time));
    const title = el("h1", "reading__title", about.title);
    title.hidden = about.title === "";
    words.append(meta, title);
    head.append(words);
    const known = about.imageUrl ? httpUrl(about.imageUrl) : null;
    // A picture with a caption belongs to it; without one the page's has been seen already, and is there.
    const image = own && (own.caption.length > 0 || !known) ? own.image : known ? { tag: "img" as const, children: [], src: known } : null;
    if (image) {
      const figure = el("figure", "reading__lead");
      figure.append(articlePicture(image, false));
      if (own && own.image === image && own.caption.length > 0) {
        const caption = el("figcaption", "");
        caption.append(...articleDom(own.caption, (href) => this.opts.onOpenExternal(href)));
        figure.append(caption);
      }
      head.append(figure);
    }
    return [head];
  }

  /** The shape of a text, standing still, with what is known of it. */
  private waiting(about: ArticleContext): HTMLElement {
    const box = el("div", "reading__text reading__wait");
    if (about.teaser) box.append(el("p", "", about.teaser));
    const status = el("p", "vh", getStrings().reading.loading);
    status.setAttribute("role", "status");
    box.append(status, ...Array.from({ length: 6 }, () => el("div", "reading__line")));
    return box;
  }

  private problem(why: ReadingProblem): HTMLElement {
    const s = getStrings();
    const box = el("div", "reading__problem");
    box.dataset["why"] = why;
    if (this.context?.teaser) box.append(el("p", "reading__teaser", this.context.teaser));
    const text = el("p", "reading__why", s.reading.problem[why]);
    text.setAttribute("role", "status");
    const row = el("div", "btns");
    row.append(this.outButton("btn btn--l"));
    if (isPassing(why)) row.append(button("btn btn--l btn--soft reading__again", s.errors.tryAgain, () => this.context && void this.load(this.context.url)));
    box.append(text, row);
    return box;
  }

  /** At the end of the text: the way to the page it is from. */
  private source(): HTMLElement {
    const box = el("p", "reading__source reading__more");
    box.append(this.outButton("btn btn--soft"));
    return box;
  }

  private outButton(className: string): HTMLButtonElement {
    const b = button(className, "", () => this.toBrowser());
    b.append(getStrings().reading.openBrowser, icon("out", true));
    return b;
  }

  private around({ also, followUps }: ArticleContext): HTMLElement[] {
    const s = getStrings();
    return [
      ...(followUps.length > 0 ? [this.list(s.overview.followUps, followUps)] : []),
      ...(also.length > 0 ? [this.list(s.reading.also, also)] : []),
    ];
  }

  private list(heading: string, articles: readonly KnownArticle[]): HTMLElement {
    const box = el("section", "reading__more");
    const rows = el("ul", "rows");
    for (const { url, title, outlet, publishedAt } of articles) {
      const href = httpUrl(url);
      if (!href) continue;
      const a = link("rows__main", href, () => this.opts.onOpen(url));
      const time = publishedAt ? storyTime(publishedAt, Date.now()) : "";
      a.append(el("small", "", time ? `${outlet} · ${time}` : outlet), title);
      const li = el("li", "");
      li.append(a);
      rows.append(li);
    }
    box.append(el("h2", "block__title", heading), rows);
    return box;
  }

  // ---- the bar ----------------------------------------------------------------------------

  private toBrowser(): void {
    if (this.context) this.opts.onOpenExternal(this.context.url);
  }

  private toggleSaved(): void {
    const { context } = this;
    if (!context) return;
    context.isSaved = !context.isSaved;
    this.syncSaved();
    this.opts.onSave(context, context.isSaved);
  }

  /** It couldn't be kept after all, or was changed elsewhere. */
  setSaved(url: string, saved: boolean): void {
    if (this.context?.url !== url) return;
    this.context.isSaved = saved;
    this.syncSaved();
  }

  private syncSaved(): void {
    const s = getStrings().story;
    const { title = "", isSaved = false } = this.context ?? {};
    this.saveButton.hidden = title === ""; // nothing to list it by
    this.saveButton.classList.toggle("is-on", isSaved);
    this.saveButton.setAttribute("aria-pressed", String(isSaved));
    this.saveButton.setAttribute("aria-label", format(isSaved ? s.savedLabel : s.saveLabel, { title }));
  }

  private setSize(size: number, chosen = false): void {
    const { textSizes } = getConfig().reader.view;
    this.size = size in textSizes ? size : 0;
    this.page.style.setProperty("--reading-size", `${textSizes[this.size]!}rem`);
    this.sizeButton.setAttribute("aria-label", format(getStrings().reading.textSize, { step: this.size + 1, of: textSizes.length }));
    if (chosen) this.opts.onTextSize(this.size);
  }
}
