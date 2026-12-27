import type { EditionExplanation, ExplainedArticle } from "./record.js";
import type { Breakdown, Said, Saying, Term } from "../domain/terms.js";
import { measureAt, type StoryPlace } from "./story.js";
import { getConfig } from "../config/Config.js";

/**
 * The few numbers that stand on a story's picture while "Explain the ranking" is on: a choice
 * from what was noted about it (`record.ts`), nothing worked out. Which, and in what order, is
 * configuration (`explain.readout`): a term another rule brings is added there. Pure.
 */

/** One entry of `explain.readout`. */
export interface ReadoutSpec {
  /**
   * `<list>` for a list's total, `<list>.<key>` for one of its terms. Lists: `measure` (whichever
   * decided the story's place), `importance`, `personal`, `score`, `popularity`, `points`. Also
   * `rank`; and what is only said if it holds: `checks.<key>` (a condition not met),
   * `remarks.<key>`, `lead.<key>` (why it has the big picture). What a story doesn't have is left out.
   */
  term: string;
  /** Not the term's value, but this of what it says about itself (`Term.with`). */
  show?: string;
  /** The words to use (`ranking.readout.short`, `.long`), if not the term's own. */
  as?: string;
  /** Nothing to show for a 0: a dash, or not at all. */
  zero?: "dash" | "skip";
}

export interface ReadoutPart {
  /** Of its words. */
  key: string;
  /** `value`: what is shown, absent where the words say it all. */
  with: Saying;
  /** Before the value: whether it multiplies what comes before it, or is added to it. */
  sign: "" | "+" | "×";
}

export interface Readout {
  /** The most telling first. Empty: nothing is known about the story any more. */
  parts: ReadoutPart[];
  /** Worked out afterwards; the edition was made without an explanation. */
  isRecomputed: boolean;
}

export function readoutOf(record: EditionExplanation, article: ExplainedArticle | undefined, place: StoryPlace, isRecorded: boolean): Readout {
  const { small, lead } = getConfig().explain.readout;
  const specs = place.role === "lead" ? lead : small;
  return { parts: article ? specs.flatMap((spec) => part(spec, record, article, place, isRecorded) ?? []) : [], isRecomputed: !isRecorded };
}

function part(spec: ReadoutSpec, record: EditionExplanation, article: ExplainedArticle, place: StoryPlace, isRecorded: boolean): ReadoutPart | null {
  const [list = "", key] = spec.term.split(".");
  const { story } = article;
  const measure = measureAt(record, place);
  const holds = (key: string, saying: Saying = {}): ReadoutPart => ({ key: spec.as ?? key, with: saying, sign: "" });
  switch (list) {
    case "rank": {
      const rank = story?.rank?.[measure];
      return rank === undefined ? null : holds("rank", { value: { count: rank }, of: { count: article.viaTag ? record.rankedByTag : record.ranked } });
    }
    case "checks": {
      const check = story?.checks.find((c) => c.key === key);
      return check && !check.ok ? holds(check.key, check.with) : null;
    }
    case "remarks": {
      const remark = article.popularityBy.remarks.find((r) => r.key === key);
      return remark ? holds(remark.key, remark.with) : null;
    }
    case "lead":
      return key !== undefined && whyLead(record, place, isRecorded) === key ? holds(key) : null;
  }
  const lists: Record<string, Breakdown | undefined> = {
    measure: story?.by[measure],
    importance: story?.by.importance,
    personal: story?.by.personal,
    score: article.scoreBy,
    // As the selection used it, whatever its terms would come to by now.
    popularity: { ...article.popularityBy, value: article.popularity },
    points: article.points,
  };
  const from = lists[list];
  if (!from) return null;
  if (key === undefined) return valued(spec, list === "measure" ? measure : list, from.value, {}, "");
  const term = from.terms.find((t) => t.key === key);
  return term ? termPart(spec, term) : null;
}

function termPart(spec: ReadoutSpec, term: Term): ReadoutPart | null {
  const value = spec.show !== undefined ? term.with?.[spec.show] : (term.shown ?? term.value);
  // The term's own value decides whether there is anything to tell, also where something else is shown of it.
  if (value === undefined || (spec.zero === "skip" && term.value === 0)) return null;
  if (spec.zero === "dash" && term.value === 0) return valued(spec, term.key, "–", term.with, "");
  // A count or an age is told as it is, a bonus or a factor by what it does.
  const sign = typeof value !== "number" ? "" : term.op === "times" ? "×" : term.op === "add" && value > 0 ? "+" : "";
  return valued(spec, term.key, value, term.with, sign);
}

function valued(spec: ReadoutSpec, key: string, value: Said, saying: Saying | undefined, sign: ReadoutPart["sign"]): ReadoutPart {
  return { key: spec.as ?? key, with: { ...saying, value }, sign };
}

/** Why a story has its view's big picture. An edition only worked out doesn't know which step chose the one on screen: then the rule is told (`leadRule`). */
export function whyLead(record: EditionExplanation, place: StoryPlace, isRecorded: boolean): string | null {
  if (place.role !== "lead") return null;
  if (place.view === "overview" && place.why === "lead") return isRecorded ? record.lead.why : "leadRule";
  return place.why ?? null;
}
