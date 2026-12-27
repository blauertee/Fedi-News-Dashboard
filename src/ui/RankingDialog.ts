import { viewName } from "./viewNames.js";
import type { EditionExplanation, ExplainedArticle } from "../explain/record.js";
import type { EditionPage } from "./editionPage.js";
import { placesOf } from "../explain/story.js";
import { placeOrReason } from "./RankingPanel.js";
import { getConfig } from "../config/Config.js";
import { format, formatDecimal, formatNumber, formatSpan, getLocale, getStrings, plural } from "../lang/Strings.js";
import { button, el } from "./dom.js";
import { createDialog, type DialogParts } from "./dialog.js";
import { selectBox } from "./formParts.js";
import { showOverlay } from "./overlays.js";

/** What the table is drawn from: the edition on screen, and how it came about. */
export interface RankingTable {
  page: EditionPage;
  record: EditionExplanation;
  /** Noted when the edition was made; else worked out just now. */
  recorded: boolean;
}

/** One article with what its line shows and is sorted by. */
interface Row {
  article: ExplainedArticle;
  outlet: string;
  /** Its number on the page, view by view; null: it isn't there. */
  order: number | null;
  placed: string;
  bonus: number | null;
}

const COLUMNS = ["title", "outlet", "age", "favourites", "boosts", "popularity", "bonus", "score", "importance", "section", "place"] as const;
type Column = (typeof COLUMNS)[number];
/** Words are read from A, ages from the newest, places from the top; numbers from the highest. */
const ASCENDING: ReadonlySet<Column> = new Set<Column>(["title", "outlet", "age", "section", "place"]);
const NUMBERS: ReadonlySet<Column> = new Set<Column>(["age", "favourites", "boosts", "popularity", "bonus", "score", "importance"]);

/**
 * "Ranking of this edition": every article that was up for selection, with its numbers and
 * its place on the page, or why it has none. Sorted by a click on a heading or by the select
 * (the only way on a narrow screen, where each line is a small card). Read-only.
 */
export class RankingDialog {
  private readonly parts: DialogParts;
  private rows: Row[] = [];
  private composedAt = 0;
  private sortBy: Column = "importance";
  private ascending = false;
  private shown = 0;
  private readonly body = el("tbody", "");
  private readonly heads = {} as Record<Column, HTMLTableCellElement>;
  private readonly more = button("btn btn--soft ranking__more", "", () => this.showMore());
  private sort: HTMLSelectElement | null = null;
  private wanted: Promise<RankingTable | string> | null = null;

  constructor(
    root: HTMLElement,
    private readonly onArticle: (article: ExplainedArticle) => void,
  ) {
    this.parts = createDialog(root, "ranking-dialog", getStrings().ranking.table, { size: "xl", tall: true });
    this.parts.dialog.classList.add("ranking");
  }

  /** A text instead of a table: why there is none. */
  open(data: Promise<RankingTable | string>): void {
    const s = getStrings().ranking;
    const { dialog, body } = this.parts;
    this.wanted = data;
    const wait = el("p", "hint", s.loading);
    wait.setAttribute("role", "status");
    body.replaceChildren(wait);
    showOverlay(dialog);
    data
      .then((table) => {
        if (this.wanted !== data) return;
        if (typeof table === "string") wait.textContent = table;
        else this.draw(table);
      })
      .catch(() => (wait.textContent = s.time.failed));
  }

  get isOpen(): boolean {
    return this.parts.dialog.open;
  }

  private draw({ page, record, recorded }: RankingTable): void {
    const s = getStrings().ranking;
    const places = placesOf(page, record);
    const order = new Map([...places.keys()].map((url, i) => [url, i]));
    this.composedAt = record.composedAt;
    this.rows = record.articles.map((article) => ({
      article,
      outlet: record.outlets[article.outlet]!.name,
      order: order.get(article.url) ?? null,
      placed: placeOrReason(article, places.get(article.url) ?? null),
      bonus: article.scoreBy?.terms.find((t) => t.key === "interest")?.value ?? null,
    }));
    this.sortBy = "importance";
    this.ascending = false;

    const table = el("table", "ranking__table");
    const head = el("tr", "");
    for (const c of COLUMNS) {
      const cell = (this.heads[c] = el("th", NUMBERS.has(c) ? "is-number" : ""));
      cell.scope = "col";
      cell.append(button("ranking__sort", s.list[c], () => this.sortWith(c, c === this.sortBy ? !this.ascending : ASCENDING.has(c))));
      head.append(cell);
    }
    const thead = el("thead", "");
    thead.append(head);
    table.append(thead, this.body);
    table.setAttribute("aria-label", s.table);

    this.sort = selectBox("ranking-sort", s.list.sort, COLUMNS.map((c) => [c, s.list[c]]), this.sortBy, (c) => this.sortWith(c as Column, ASCENDING.has(c as Column)));
    const tools = el("label", "ranking__tools");
    tools.append(el("span", "", s.list.sort), this.sort);
    const count = [plural(s.list.count, this.rows.length), ...(record.dropped > 0 ? [plural(s.list.dropped, record.dropped)] : [])].join(" ");
    const intro = el("div", "ranking__intro");
    intro.append(...(recorded ? [] : [el("p", "rank__note", s.notRecorded)]), el("p", "hint", `${count} ${format(s.list.legend, { top: s.measures[record.measures.top], below: s.measures[record.measures.below] })}`));
    this.parts.body.replaceChildren(intro, tools, table, this.more);
    this.sortWith(this.sortBy, false);
  }

  private sortWith(column: Column, ascending: boolean): void {
    this.sortBy = column;
    this.ascending = ascending;
    if (this.sort) this.sort.value = column;
    const collator = new Intl.Collator(getLocale());
    const key = keyOf(column);
    const sign = ascending ? 1 : -1;
    this.rows.sort((a, b) => {
      const [x, y] = [key(a), key(b)];
      // What has no value stands last, whichever way the others go.
      if (x === null || y === null) return Number(x === null) - Number(y === null) || importanceOf(b) - importanceOf(a);
      const order = typeof x === "string" ? collator.compare(x, String(y)) : x - Number(y);
      return sign * order || importanceOf(b) - importanceOf(a);
    });
    for (const c of COLUMNS) this.heads[c].setAttribute("aria-sort", c === column ? (ascending ? "ascending" : "descending") : "none");
    this.shown = 0;
    this.body.replaceChildren();
    this.showMore();
  }

  private showMore(): void {
    const { tableRows } = getConfig().explain;
    const next = this.rows.slice(this.shown, this.shown + tableRows).map((r) => this.line(r));
    const first = this.shown > 0 ? next[0] : null;
    this.body.append(...next);
    this.shown += next.length;
    const left = this.rows.length - this.shown;
    this.more.hidden = left <= 0;
    if (left > 0) this.more.textContent = plural(getStrings().ranking.list.more, Math.min(left, tableRows));
    first?.querySelector("button")?.focus({ preventScroll: true }); // the button just pressed is further down now, or gone
  }

  private line(row: Row): HTMLTableRowElement {
    const { article, outlet, placed, bonus } = row;
    const { ranking, view } = getStrings();
    const { list } = ranking;
    const decimal = (n: number | null): string => (n === null ? list.unknown : formatDecimal(n));
    const text: Record<Exclude<Column, "title">, string> = {
      outlet,
      age: article.postedAt === null ? list.unknown : formatSpan(this.composedAt - (article.publishedAt ?? article.postedAt)),
      favourites: formatNumber(article.favourites),
      boosts: formatNumber(article.reblogs),
      popularity: decimal(article.popularity),
      bonus: decimal(bonus),
      score: decimal(article.score),
      importance: decimal(article.story?.by.importance.value ?? null),
      section: article.section ? viewName(article.section) : list.unknown,
      place: placed,
    };
    const tr = el("tr", row.order === null ? "" : "is-placed");
    tr.dataset["url"] = article.url;
    const title = el("th", "ranking__title");
    title.scope = "row";
    const open = button("rank__article", article.title, () => this.onArticle(article));
    if (article.lang) open.lang = article.lang;
    title.append(open);
    tr.append(title);
    for (const c of COLUMNS) {
      if (c === "title") continue;
      const cell = el("td", `ranking__${c}${NUMBERS.has(c) ? " is-number" : ""}`, text[c]);
      cell.dataset["label"] = list[c];
      tr.append(cell);
    }
    // Anywhere on the line; the button is for the keyboard, and says what the line is.
    tr.addEventListener("click", (e) => {
      if (!(e.target as Element).closest("button")) this.onArticle(article);
    });
    return tr;
  }
}

const importanceOf = ({ article }: Row): number => article.story?.by.importance.value ?? -1;

function keyOf(column: Column): (row: Row) => string | number | null {
  switch (column) {
    case "title":
      return (r) => r.article.title;
    case "outlet":
      return (r) => r.outlet;
    case "age":
      return ({ article: { postedAt, publishedAt } }) => (postedAt === null ? null : -(publishedAt ?? postedAt));
    case "favourites":
      return (r) => r.article.favourites;
    case "boosts":
      return (r) => r.article.reblogs;
    case "popularity":
      return (r) => r.article.popularity;
    case "bonus":
      return (r) => r.bonus;
    case "score":
      return (r) => r.article.score;
    case "importance":
      return (r) => r.article.story?.by.importance.value ?? null;
    case "section":
      return (r) => (r.article.section ? viewName(r.article.section) : null);
    case "place":
      return (r) => r.order;
  }
}
