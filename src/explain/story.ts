import type { EditionExplanation, ExplainedArticle } from "./record.js";
import type { EditionPage } from "../ui/editionPage.js";
import type { Measure } from "../ui/editionLogic.js";
import { frontViews, type ViewId } from "../ui/frontPageModel.js";
import { getConfig } from "../config/Config.js";

/** One story's part of an edition's explanation (`record.ts`): where it stands, and among whom. Pure. */

/** Where a story stands on the page: its view, and its number there. */
export interface StoryPlace {
  view: ViewId;
  /** `lead`: the view's big picture. `rest`: behind the line at its end. `followUp`, `topics`: in those blocks of the overview. */
  role: "lead" | "row" | "rest" | "followUp" | "topics";
  /** From 1, the big picture included. */
  at: number;
  of: number;
  /** For the big picture: why this one (`FrontView.leadWhy`). */
  why?: string;
}

/** Where every story of a page stands, by address — in the views as they are drawn. What waits behind a line the page only counts: `record` knows it. */
export function placesOf(page: EditionPage, record: Pick<EditionExplanation, "articles">): Map<string, StoryPlace> {
  const behind = new Map<string, { url: string }[]>();
  for (const { url, story } of record.articles) {
    if (!story?.rest || !story.block) continue;
    const list = behind.get(story.block) ?? [];
    list[story.rest - 1] = { url };
    behind.set(story.block, list);
  }
  const places = new Map<string, StoryPlace>();
  for (const v of frontViews(page)) {
    const put = (role: StoryPlace["role"], stories: readonly { url: string }[], from = 0, of = stories.length): void =>
      stories.forEach((s, i) => places.set(s.url, { view: v.id, role, at: from + i + 1, of, ...(role === "lead" && v.leadWhy ? { why: v.leadWhy } : {}) }));
    const lead = v.lead ? [v.lead] : [];
    const shown = lead.length + v.stories.length;
    const of = shown + (v.rest?.count ?? 0);
    put("lead", lead, 0, of);
    put("row", v.stories, lead.length, of);
    if (v.rest) put("rest", behind.get(v.id === "more" ? v.id : `section:${v.id}`) ?? [], shown, of);
    put("followUp", v.followUps);
    put("topics", v.topics);
  }
  return places;
}

/** By which measure a block's stories were chosen and ordered; `isLead`: its big story, which goes by that of the overview. */
export function measureOf(record: EditionExplanation, block: string | undefined, isLead = false): Measure {
  return isLead || block === "briefing" || block === "continuity" ? record.measures.top : record.measures.below;
}

/** The measure a story's place on the page goes by, wherever an edition worked out later would put it. */
export function measureAt(record: EditionExplanation, { view, role }: StoryPlace): Measure {
  const isBig = role === "lead" && view !== "videos";
  return isBig || (view === "overview" && role !== "topics") ? record.measures.top : record.measures.below;
}

export interface Rival {
  article: ExplainedArticle;
  rank: number;
  value: number;
  isSelf: boolean;
}

/**
 * The stories just before and after this one, by the measure of the block it is in (or would
 * have been in): of the whole pool for the top block, of its own section below it.
 */
export function rivals(record: EditionExplanation, article: ExplainedArticle): { measure: Measure; list: Rival[] } {
  const block = article.story?.block;
  const measure = measureOf(record, block, article.story?.lead);
  const isTop = (key: string | undefined): boolean => key === "briefing" || key === "continuity";
  const sections = new Set(record.articles.map((a) => a.story?.block));
  /** Where a story below the overview could stand: in its section, or with the rest if this edition has none for it. */
  const homeOf = (a: ExplainedArticle): string => (!a.flags?.satire && sections.has(`section:${a.section}`) ? `section:${a.section}` : "more");
  const sameField = (a: ExplainedArticle): boolean => {
    if (Boolean(a.viaTag) !== Boolean(article.viaTag)) return false;
    if (isTop(block) || article.viaTag) return true;
    const other = a.story!.block;
    if (isTop(other)) return false;
    // The videos were chosen from all sections.
    if (block === "videos" || other === "videos") return block === other;
    return homeOf(a) === homeOf(article);
  };
  const field = record.articles
    .filter((a) => a.story?.rank && sameField(a))
    .map((a): Rival => ({ article: a, rank: a.story!.rank![measure], value: a.story!.by[measure].value, isSelf: a === article }))
    .sort((a, b) => a.rank - b.rank);
  const own = field.findIndex((r) => r.isSelf);
  const { neighbours } = getConfig().explain;
  return { measure, list: own < 0 ? [] : field.slice(Math.max(0, own - neighbours), own + neighbours + 1) };
}
