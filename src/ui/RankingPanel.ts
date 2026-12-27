import { viewName } from "./viewNames.js";
import { rubricOf, type SectionId } from "../domain/models.js";
import { SUBJECT_ROOTS, wholeOf } from "../domain/taxonomy.js";
import type { EditionExplanation, ExplainedArticle, ExplainedStory } from "../explain/record.js";
import type { StoryOrigins } from "../explain/origins.js";
import type { EditionPage } from "./editionPage.js";
import type { Measure, Relaxation } from "./editionLogic.js";
import { total, type Breakdown, type Check, type Remark } from "../domain/terms.js";
import { whyLead } from "../explain/readout.js";
import { measureAt, placesOf, rivals, type Rival, type StoryPlace } from "../explain/story.js";
import {
  format,
  formatDateTime,
  formatDecimal,
  formatList,
  formatNumber,
  formatPercent,
  getStrings,
  plural,
} from "../lang/Strings.js";
import { topicLabel } from "../topics/topicNames.js";
import { httpUrl } from "../util/url.js";
import { nameOfLanguage } from "./LanguageSettings.js";
import { button, el, link } from "./dom.js";
import { said, told, word } from "./termText.js";

/** What the ranking of one article is shown from. */
export interface RankingPanelInput {
  url: string;
  /** The edition on screen: where stories really stand. */
  page: EditionPage;
  record: EditionExplanation;
  /** `record` was noted when the edition was made; else it was worked out just now. */
  recorded: boolean;
  origins: StoryOrigins | null;
  /** An edition made at this moment, for comparison; null: none is shown. */
  now: Promise<{ explanation: EditionExplanation; page: EditionPage }> | null;
}

export interface RankingPanelActions {
  onOpenExternal(url: string): void;
  /** Another article's explanation. */
  onArticle(url: string): void;
  onTable(): void;
}

/**
 * How one story came to its place, in full: the details under "Why am I seeing this?" while
 * "Explain the ranking" is on. It knows no rule: it lists the terms, checks and remarks that were
 * noted (`domain/terms`), each with the words the locale has for its key.
 */
export function rankingPanel(input: RankingPanelInput, actions: RankingPanelActions): HTMLElement {
  const s = getStrings().ranking;
  const box = el("div", "rank");
  const article = input.record.articles.find((a) => a.url === input.url);
  if (!input.recorded) box.append(el("p", "rank__note", s.notRecorded));
  if (!article) {
    box.append(el("p", "", s.gone), toTable(actions));
    return box;
  }
  const { story } = article;
  const place = placesOf(input.page, input.record).get(input.url) ?? null;
  box.append(
    placeGroup(article, input, place, actions),
    ...(story ? [importanceGroup(story, input.record)] : []),
    group("popularity", ...article.popularityBy.remarks.map(remark), breakdownList({ ...article.popularityBy, value: article.popularity }, s.results.popularity)),
    attentionGroup(article),
    interestsGroup(article, input.origins),
    ...(story ? [scoreGroup(article, story, input.record)] : []),
    ...(story ? [selectionGroup(article, story, input, actions)] : []),
    timeGroup(article, input, place),
    factsGroup(article, input.record, input.origins, actions),
    toTable(actions),
  );
  return box;
}

/** A past edition nobody noted anything about. */
export function noRankingPanel(): HTMLElement {
  const box = el("div", "rank");
  box.append(el("p", "rank__note", getStrings().ranking.notRecordedPast));
  return box;
}

function toTable(actions: RankingPanelActions): HTMLElement {
  const row = el("div", "dlg__actions");
  row.append(button("btn btn--soft rank__table", getStrings().ranking.table, () => actions.onTable()));
  return row;
}

// ---- words shared with the table -------------------------------------------------------

/** "Überblick: großes Bild", "Welt: Platz 3 von 9". */
export function placeText({ view, role, at, of }: StoryPlace): string {
  const { ranking, view: views, overview } = getStrings();
  const params = { view: viewName(view), at, of };
  if (role === "lead") return format(ranking.place.lead, params);
  if (role === "row" || role === "rest") return format(ranking.place[role], params);
  return format(ranking.place.block, { ...params, block: role === "topics" ? overview.yourTopics : overview.followUps });
}

/** Where an article stands, or why it doesn't. */
export function placeOrReason(article: ExplainedArticle, place: StoryPlace | null): string {
  const s = getStrings().ranking;
  if (place) return placeText(place);
  return article.omitted ? word(s.omitted, article.omitted.why) : s.place.none;
}

// ---- terms, whatever they are ---------------------------------------------------------------

const remark = ({ key, with: saying }: Remark): HTMLElement => note(told(getStrings().ranking.remarks, key, saying) || key);

/** A number as the list of its terms, the result below; before a factor what it is applied to. */
function breakdownRows({ terms, value }: Breakdown, result: string): Fact[] {
  const { terms: words, how } = getStrings().ranking;
  const rows: Fact[] = [];
  terms.forEach((t, i) => {
    const before = terms.slice(0, i).filter((b) => b.op !== "info");
    if ((t.op === "times" || t.op === "atMost") && before.at(-1)?.op === "add") rows.push({ term: words.subtotal, value: formatDecimal(total(before)) });
    const written = t.shown !== undefined ? said(t.shown) : t.op === "add" ? formatDecimal(t.value, 2, true) : formatDecimal(t.value);
    rows.push({ term: word(words, t.key), value: t.op === "times" ? `× ${written}` : t.op === "atMost" ? `≤ ${written}` : written, how: told(how, t.key, t.with) });
  });
  return [...rows, { term: result, value: formatDecimal(value), strong: true }];
}

const breakdownList = (b: Breakdown, result: string): HTMLElement => facts(...breakdownRows(b, result));

// ---- the groups ----------------------------------------------------------------------------

type GroupId = keyof ReturnType<typeof getStrings>["ranking"]["groups"];

function group(id: GroupId, ...content: (HTMLElement | null)[]): HTMLElement {
  const box = el("section", `rank__group rank__group--${id}`);
  const title = el("h3", "rank__title", getStrings().ranking.groups[id]);
  title.id = `rank-${id}`;
  box.setAttribute("aria-labelledby", title.id);
  box.append(title, ...content.filter((c) => c !== null));
  return box;
}

const note = (text: string): HTMLElement => el("p", "hint", text);

/** A line of a definition list: what it is, its value, how it comes about in small print. `strong`: a result. */
type Fact = { term: string; value: string | HTMLElement; how?: string | undefined; strong?: boolean };

function facts(...rows: (Fact | null)[]): HTMLElement {
  const list = el("dl", "facts");
  for (const row of rows) {
    if (!row) continue;
    const line = el("div", row.strong ? "facts__row facts__row--sum" : "facts__row");
    const value = el("dd", "facts__value");
    value.append(row.value);
    line.append(el("dt", "facts__term", row.term), value);
    if (row.how) line.append(el("dd", "facts__how", row.how));
    list.append(line);
  }
  return list;
}

function placeGroup(article: ExplainedArticle, { record, recorded }: RankingPanelInput, place: StoryPlace | null, actions: RankingPanelActions): HTMLElement {
  const s = getStrings().ranking;
  const { story, omitted } = article;
  const of = article.viaTag ? record.rankedByTag : record.ranked;
  const other = record.articles.find((a) => a.url === omitted?.by);
  const inOverview = place?.view === "overview";
  // How an edition that was only worked out came about says nothing about the one on screen.
  const why = place && (place.role === "lead" ? whyLead(record, place, recorded) : place.role === "row" || place.role === "rest" ? null : place.role);
  return group(
    "place",
    facts(
      { term: s.place.label, value: place ? placeText(place) : s.place.none, strong: true },
      !place && omitted ? { term: s.place.reason, value: word(s.omitted, omitted.why) } : null,
      other ? { term: omitted?.why === "read" ? s.place.readInstead : s.place.under, value: articleButton(other, actions) } : null,
      story?.rank && !article.viaTag ? { term: s.place.byImportance, value: format(s.place.rank, { rank: story.rank.importance, of }) } : null,
      story?.rank ? { term: s.place.byScore, value: format(s.place.rank, { rank: story.rank.personal, of }) } : null,
    ),
    why ? note(word(s.placeWhy, why)) : null,
    place?.view === "more" && article.section && !article.flags?.satire ? note(format(s.place.noSection, { section: viewName(article.section) })) : null,
    article.subject && article.section ? note(`${format(s.place.noSection, { section: viewName(article.subject) })} ${format(s.place.instead, { section: viewName(article.section) })}`) : null,
    place ? note(s.orders[measureAt(record, place)]) : null,
    recorded && !inOverview && story?.barred && !article.viaTag ? note(word(s.selection.barred, story.barred)) : null,
  );
}

function attentionGroup(article: ExplainedArticle): HTMLElement {
  const s = getStrings().ranking.attention;
  const more = article.postCount - article.posts.length;
  const [strangers, boosted, unknown] = [article.viaTag !== undefined, article.posts.some((p) => p.boostedBy && !p.direct), article.posts.some((p) => p.reblogs > 0 && !p.boostedBy && !p.direct)];
  return group(
    "attention",
    facts(
      ...article.posts.map((p): Fact => ({
        term: p.acct ? `@${p.acct}` : s.stranger,
        value: format(s.counts, { favourites: p.favourites, boosts: p.reblogs }),
        how: [
          p.boostedBy ? format(s.boostedBy, { accounts: formatList(p.boostedBy.map((a) => `@${a}`)) }) : p.direct ? s.direct : "",
          p.readAt > 0 ? format(s.readAt, { time: formatDateTime(p.readAt) }) : "", // 0: never from a server
        ].filter(Boolean).join(" · "),
      })),
      more > 0 || article.posts.length !== 1
        ? { term: s.total, value: format(s.counts, { favourites: article.favourites, boosts: article.reblogs }), how: more > 0 ? plural(s.more, more) : undefined }
        : null,
      article.postedAt === null ? null : { term: s.posted, value: formatDateTime(article.postedAt) },
      article.publishedAt === undefined ? null : { term: s.published, value: formatDateTime(article.publishedAt), how: s.publishedHow },
      ...breakdownRows(article.points, getStrings().ranking.results.points).map((row) => (row.strong ? { ...row, value: formatNumber(article.points.value) } : row)),
    ),
    boosted && !strangers ? note(s.boostIncluded) : null,
    unknown && !strangers ? note(s.arrivalUnknown) : null,
    note(s.note),
  );
}

function interestsGroup({ topics }: ExplainedArticle, origins: StoryOrigins | null): HTMLElement {
  const s = getStrings().ranking.interests;
  if (!topics) return group("interests", note(s.unknown));
  if (topics.length === 0) return group("interests", note(s.noTopics));
  const from = (id: string): string => {
    const o = origins?.topics.get(id);
    return o ? format(o.from === "tag" ? s.fromTag : o.from === "title" ? s.fromTitle : s.fromTeaser, { spelling: o.spelling }) : "";
  };
  const named = topics.filter((t) => typeof t !== "string");
  const neutral = topics.filter((t) => typeof t === "string");
  const signed = (n: number): string => formatDecimal(n, 2, true);
  const rows = named.map((t): Fact => {
    const liked =
      t.contribution > 0
        ? format(s.liked, { affinity: signed(t.affinity), weight: formatDecimal(t.specificity * t.support), value: formatDecimal(t.contribution) })
        : t.affinity > 0
          ? format(s.rare, { affinity: signed(t.affinity) })
          : "";
    const disliked = t.effective < 0 ? format(t.effectiveOf === t.id ? s.disliked : s.dislikedVia, { affinity: signed(t.effective), topic: topicLabel(t.effectiveOf) }) : "";
    return { term: topicLabel(t.id), value: [liked, disliked].filter(Boolean).join("; "), how: from(t.id) };
  });
  return group(
    "interests",
    named.length === 0 ? note(s.allNeutral) : null,
    facts(...rows, neutral.length > 0 ? { term: s.neutral, value: neutral.map((id) => (from(id) ? `${topicLabel(id)} (${from(id)})` : topicLabel(id))).join(", ") } : null),
    named.some((t) => t.contribution > 0) ? note(s.likedHow) : null,
    [...(origins?.topics.values() ?? [])].some((o) => o.from === "tag") ? note(s.tagNote) : null,
  );
}

/** What on the page goes by a measure. */
function useOf(measure: Measure, { measures: { top, below } }: EditionExplanation): HTMLElement {
  const s = getStrings().ranking.uses;
  return note(top === measure ? (below === measure ? s.both : s.top) : below === measure ? s.below : s.neither);
}

function scoreGroup({ scoreBy }: ExplainedArticle, story: ExplainedStory, record: EditionExplanation): HTMLElement {
  const s = getStrings().ranking.results;
  return group("score", useOf("personal", record), scoreBy ? breakdownList(scoreBy, s.score) : null, breakdownList(story.by.personal, s.personal));
}

function importanceGroup(story: ExplainedStory, record: EditionExplanation): HTMLElement {
  const { checks, results, whatIf, notAsked } = getStrings().ranking;
  // Said only as long as no condition asks it after all.
  const open = record.notAsked.filter((key) => !story.checks.some((c) => c.key === key));
  return group(
    "importance",
    useOf("importance", record),
    breakdownList(story.by.importance, results.importance),
    el("h4", "rank__sub", whatIf.title),
    facts(...story.whatIf.map((w): Fact => ({ term: told(whatIf, w.key, w.with) || w.key, value: formatDecimal(w.value) }))),
    el("h4", "rank__sub", checks.title),
    checklist(story.checks),
    ...(story.sectionChecks ? [el("h4", "rank__sub", checks.sectionTitle), checklist(story.sectionChecks)] : []),
    ...open.map((key) => note(word(notAsked, key))),
  );
}

function checklist(list: readonly Check[]): HTMLElement {
  const { yes, no } = getStrings().ranking.checks;
  const ul = el("ul", "checklist");
  for (const check of list) {
    const li = el("li", check.ok ? "" : "is-missing");
    li.append(el("b", "checklist__answer", check.ok ? yes : no), el("span", "", checkText(check)));
    li.dataset["rule"] = check.key;
    ul.append(li);
  }
  return ul;
}

/** A condition for the big picture, in words. */
function checkText({ key, with: saying }: Check): string {
  return told(getStrings().ranking.checks, key, saying) || key;
}

function selectionGroup(article: ExplainedArticle, story: ExplainedStory, { record, recorded, page }: RankingPanelInput, actions: RankingPanelActions): HTMLElement {
  const { selection: s, measures } = getStrings().ranking;
  const { measure, list } = rivals(record, article);
  const lines: HTMLElement[] = [];
  if (recorded && story.top) {
    const { how, step, value, relaxed } = story.top;
    lines.push(note(format(s[how], { step, value: formatDecimal(value), count: record.lead.eligible })));
    if (relaxed) lines.push(note(s.relaxed));
  }
  const others = story.others.flatMap((url) => record.articles.find((a) => a.url === url) ?? []);
  if (others.length > 0) {
    const ul = el("ul", "rank__others");
    for (const o of others) {
      const li = el("li", "");
      li.append(el("span", "hint", record.outlets[o.outlet]!.name), articleButton(o, actions));
      ul.append(li);
    }
    lines.push(el("h4", "rank__sub", s.others), ...(story.preferredFor ? [note(word(s.preferred, story.preferredFor))] : []), ul);
  }
  if (list.length > 1) lines.push(el("h4", "rank__sub", format(s.around, { measure: measures[measure] })), rivalList(list, record, page, story.block === "briefing", actions));
  if (recorded && record.relaxed.length > 0) lines.push(el("h4", "rank__sub", s.loosened), ...record.relaxed.map((r) => note(loosened(r))));
  return group("selection", ...lines);
}

function loosened({ cap, limit, actual }: Relaxation): string {
  const s = getStrings().ranking.selection;
  const names: Record<Relaxation["cap"], string> = {
    "briefing.perOutletMax": s.caps.topOutlet,
    "briefing.perSectionMax": s.caps.topSection,
    "briefing.minDistinctSections": s.caps.topSections,
    "section.perOutletMax": s.caps.sectionOutlet,
    "section.bigStory": s.caps.sectionBig,
    "videos.perOutletMax": s.caps.videoOutlet,
    carryOverMax: s.caps.carried,
    outletShareMax: s.caps.share,
  };
  const said = cap === "outletShareMax" ? formatPercent : formatNumber;
  return format(s.loosenedTo, { cap: names[cap], actual: said(actual), limit: said(limit) });
}

/** `top`: those above a story of the overview that couldn't lead say why. */
function rivalList(list: readonly Rival[], record: EditionExplanation, page: EditionPage, top: boolean, actions: RankingPanelActions): HTMLElement {
  const s = getStrings().ranking.selection;
  const places = placesOf(page, record);
  const ol = el("ol", "rivals");
  for (const { article, rank, value, isSelf } of list) {
    const li = el("li", isSelf ? "rivals__self" : "");
    const text = el("div", "rivals__text");
    const failed = top && !isSelf ? article.story!.checks.find((c) => !c.ok) : undefined;
    const missing = failed ? format(s.notLead, { reason: checkText(failed) }) : "";
    text.append(
      isSelf ? el("b", "", s.self) : articleButton(article, actions),
      el("span", "hint", [record.outlets[article.outlet]!.name, placeOrReason(article, places.get(article.url) ?? null), missing].filter(Boolean).join(" · ")),
    );
    li.append(el("span", "rivals__rank", formatNumber(rank)), text, el("span", "rivals__value", formatDecimal(value)));
    ol.append(li);
  }
  return ol;
}

/** Then and now, side by side; the second column fills in when it is worked out. */
function timeGroup(x: ExplainedArticle, { url, record, now }: RankingPanelInput, place: StoryPlace | null): HTMLElement {
  const s = getStrings().ranking;
  const made = facts({ term: s.time.composed, value: formatDateTime(record.composedAt) });
  if (!now) return group("time", made, note(s.time.frozen));
  const table = el("table", "thennow");
  const head = el("tr", "");
  const th = (text: string, scope: "col" | "row"): HTMLElement => {
    const cell = el("th", "", text);
    cell.scope = scope;
    return cell;
  };
  head.append(el("td", ""), th(s.time.then, "col"), th(s.time.now, "col"));
  table.append(head);
  const then = figures(x, place);
  const rows = [s.groups.attention, s.groups.popularity, s.groups.importance, s.results.personal, s.place.label].map((label, i) => {
    const tr = el("tr", "");
    const cell = el("td", "", "…");
    tr.append(th(label, "row"), el("td", "", then[i]), cell);
    table.append(tr);
    return cell;
  });
  table.setAttribute("aria-busy", "true");
  const outcome = note(s.time.nowNote);
  void now
    .then(({ explanation, page }) => {
      const article = explanation.articles.find((a) => a.url === url);
      const after = article ? figures(article, placesOf(page, explanation).get(url) ?? null) : null;
      rows.forEach((cell, i) => (cell.textContent = after ? after[i]! : "–"));
      if (!after) outcome.textContent = s.gone;
    })
    .catch(() => {
      for (const cell of rows) cell.textContent = "–";
      outcome.textContent = s.time.failed;
    })
    .finally(() => table.removeAttribute("aria-busy"));
  return group("time", made, note(s.time.frozen), table, outcome);
}

/** Reactions, popularity, importance, score with age, place — as the comparison lists them. */
function figures(article: ExplainedArticle, place: StoryPlace | null): string[] {
  const { story } = article;
  return [
    format(getStrings().ranking.attention.counts, { favourites: article.favourites, boosts: article.reblogs }),
    formatDecimal(article.popularity),
    story ? formatDecimal(story.by.importance.value) : "–",
    story ? formatDecimal(story.by.personal.value) : "–",
    placeOrReason(article, place),
  ];
}

/** What names a story's section, in words; the topics make it more precise where the publisher's own word covers several. */
function sectionHow({ section, sectionBy, regional }: ExplainedArticle, origins: StoryOrigins | null): string | undefined {
  const s = getStrings().ranking.facts;
  if (!section) return undefined;
  if (section === "region" && regional) return format(s.regionBy[regional.by], { place: regional.place ?? "" });
  if (sectionBy === "topics" || sectionBy === "words" || sectionBy === "local" || sectionBy === "others") return s.sectionBy[sectionBy];
  if (!origins) return undefined;
  const how = sectionBy ? s.sectionBy[sectionBy] : origins.section && origins.section in s.sectionBy ? s.sectionBy[origins.section as keyof typeof s.sectionBy] : s.sectionPage;
  return isNarrow(section) ? format(s.sectionNarrowed, { how }) : how;
}
/** Whether it is one of several subjects of a rubric, and not the one that stands for it. */
function isNarrow(section: SectionId): boolean {
  const rubric = rubricOf(section);
  return SUBJECT_ROOTS.includes(section) && rubric !== undefined && rubric !== "national" && rubric !== "world" && wholeOf(rubric) !== section;
}

function factsGroup(article: ExplainedArticle, { outlets }: EditionExplanation, origins: StoryOrigins | null, actions: RankingPanelActions): HTMLElement {
  const { ranking, view, story: words } = getStrings();
  const s = ranking.facts;
  const outlet = outlets[article.outlet]!;
  const { section, lang, flags } = article;
  const kinds = [flags?.opinion ? words.flag.opinion : "", flags?.satire ? words.flag.satire : "", flags?.paywalled ? words.flag.paywalled : "", flags?.live ? s.live : "", flags?.form ? s.form[flags.form] : ""].filter(Boolean);
  const external = (href: string | null, label: string): HTMLElement | null => (href ? button("btn btn--text", label, () => actions.onOpenExternal(href)) : null);
  const row = el("div", "rank__links");
  const [open, post] = [external(httpUrl(article.url), s.openArticle), external(article.postUrl ? httpUrl(article.postUrl) : null, s.openPost)];
  row.append(...[open, post].filter((b) => b !== null));
  const href = httpUrl(article.url);
  let address: string | HTMLElement = article.url;
  if (href) {
    address = link("rank__address", href, () => actions.onOpenExternal(href));
    address.textContent = article.url;
  }
  return group(
    "facts",
    facts(
      { term: s.outlet, value: outlet.name === outlet.domain ? outlet.domain : `${outlet.name} (${outlet.domain})` },
      {
        term: s.section,
        value: section ? viewName(section) : s.sectionNone,
        how: sectionHow(article, origins),
      },
      {
        term: s.language,
        value: lang ? nameOfLanguage(lang) : s.languageUnknown,
        how: !lang || !origins ? undefined : origins.languageByWords ? s.languageWords : s.languagePage,
      },
      kinds.length > 0 ? { term: s.flags, value: kinds.join(", ") } : null,
      { term: s.article, value: address },
    ),
    row,
  );
}

function articleButton(article: ExplainedArticle, actions: RankingPanelActions): HTMLElement {
  const b = button("rank__article", article.title, () => actions.onArticle(article.url));
  if (article.lang) b.lang = article.lang;
  return b;
}
