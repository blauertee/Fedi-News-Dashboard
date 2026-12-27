import type { SectionId } from "../domain/models.js";
import { editionDay, type Daypart } from "./editionLogic.js";
import { viewOf, type EditionPage, type EditionRest, type PageBlock, type PageRest, type StorySnapshot } from "./editionPage.js";
import type { Zone } from "../hashtags/evidence.js";
import { getConfig } from "../config/Config.js";
import { format, formatDate, formatFullDate, formatList, formatTime, formatWeekday, getStrings } from "../lang/Strings.js";

/**
 * What the front page shows, worked out from an edition's page: its views, what
 * stands in each, the way from one to the next, and the words for times and
 * editions. Pure (it reads strings and config, no DOM), so `FrontPage` only draws.
 */

export type ViewId = "overview" | SectionId | "videos" | "more";
/** Every view but the first: the ones a contents line and a "Next" button lead to. */
export type InnerViewId = Exclude<ViewId, "overview">;

/** A view's id as it stands in an address ("#arbeit-sozialwissenschaften") and in the ids of elements, which know no spaces. */
export const slugOf = (id: ViewId): string => id.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "");

export interface FrontView {
  id: ViewId;
  /** The larger story at the top; null where none stands out. */
  lead: StorySnapshot | null;
  /** Why it is that one (`ranking.placeWhy`); null without one. */
  leadWhy: string | null;
  stories: StorySnapshot[];
  /** "What happened next" (overview only). */
  followUps: StorySnapshot[];
  /** "On your topics" (overview only): what followed hashtags brought. */
  topics: StorySnapshot[];
  /** Top stories that belong to this section, already on the overview. */
  already: StorySnapshot[];
  /** What else the section has, behind a line; null: nothing. With as many of its `stories` as were opened (`openRest`). */
  rest: PageRest | null;
}

/** The edition's views in page order: overview, sections, videos, the rest. Empty when it has no story. */
export function frontViews(page: EditionPage): FrontView[] {
  const of = (kind: string): StorySnapshot[] => page.blocks.find((b) => b.kind === kind)?.stories ?? [];
  const top = of("briefing");
  const sections = page.blocks.filter((b) => b.kind === "section");
  const more = page.blocks.filter((b) => b.kind === "more");
  const inner: FrontView[] = [
    ...sections.map((b) => ({ ...view(b.section!, b.stories, leadOf(b), "sectionLead"), rest: b.rest ?? null })),
    // The first video carries the buttons that start them, so there is always one.
    ...split("videos", of("videos"), of("videos").find(mayLead) ?? of("videos")[0] ?? null, "videoLead"),
    // A section like the others; but where nothing in it is worth a big picture, a joke or a column doesn't open it.
    ...more.map((b) => ({ ...view("more", [...b.stories].sort((a, b) => Number(mayLead(b)) - Number(mayLead(a))), leadOf(b), "sectionLead"), rest: b.rest ?? null })),
  ].map((v) => ({ ...v, already: top.filter((s) => (v.id === "videos" ? s.kind === "video" && s.video !== undefined : s.section === v.id)) }));
  const briefing = page.blocks.find((b) => b.kind === "briefing");
  const overview = view("overview", top, briefing ? leadOf(briefing) : null, page.lead === null ? "leadNone" : "lead");
  const followUps = of("continuity");
  return top.length + followUps.length === 0 ? inner : [{ ...overview, followUps, topics: of("topics") }, ...inner];
}

/** The story the composer chose to stand out. */
function leadOf({ lead, stories }: PageBlock): StorySnapshot | null {
  return stories.find((s) => s.url === lead) ?? null;
}

function split(id: InnerViewId, stories: StorySnapshot[], lead: StorySnapshot | null, why: string | null): FrontView[] {
  return stories.length === 0 ? [] : [view(id, stories, lead, why)];
}

function view(id: ViewId, stories: StorySnapshot[], lead: StorySnapshot | null, why: string | null): FrontView {
  return { id, lead, leadWhy: lead && why, stories: stories.filter((s) => s !== lead), followUps: [], topics: [], already: [], rest: null };
}

/**
 * Put the first of the rest of these views on the page (`opened`: how many of which), for as long as this tab has it: from now on they are stories
 * of the page like the others (`storiesOf`, `storiesIn`). A view whose stories aren't kept any more has no rest.
 */
export function openRest(page: Pick<EditionPage, "blocks">, rest: EditionRest | null, opened: Readonly<Record<string, number>>): void {
  for (const block of page.blocks) {
    const wanted = opened[viewOf(block)] ?? 0;
    if (!block.rest || wanted <= (block.rest.stories?.length ?? 0)) continue;
    const stories = rest?.[viewOf(block)] ?? [];
    Object.assign(block.rest, { count: Math.min(block.rest.count, stories.length), stories: stories.slice(0, wanted) });
  }
}

/** How many still wait behind the line. */
export const leftOf = (rest: PageRest | null | undefined): number => (rest ? rest.count - (rest.stories?.length ?? 0) : 0);

/** How many of a view's rest are open after one more press of its line. One or two that would be left come along, as when the edition is made. */
export function afterPress(page: Pick<EditionPage, "blocks">, view: string): number {
  const rest = page.blocks.find((b) => viewOf(b) === view)?.rest;
  const { frontPage, edition } = getConfig().ui;
  const left = leftOf(rest) - frontPage.restStep;
  return rest ? (left < edition.restMin ? rest.count : rest.count - left) : 0;
}

/** Satire, opinion, stories for subscribers and live formats never stand at the top of a view (elsewhere the composer sees to that). */
function mayLead({ flags }: StorySnapshot): boolean {
  return !flags?.satire && !flags?.opinion && !flags?.paywalled && !flags?.live;
}

/** Every story of a view that has its place in it, in order; of the rest what was opened. */
export function storiesIn(v: FrontView): StorySnapshot[] {
  return [...(v.lead ? [v.lead] : []), ...v.stories, ...v.followUps, ...v.topics, ...(v.rest?.stories ?? [])];
}

/** In which zone of the page each story stands: how likely one is opened depends on that, too (`hashtags/evidence`). */
export function zonesOf(views: readonly FrontView[]): Map<string, Zone> {
  const { lowRowFrom } = getConfig().hashtagFollow.evidence;
  const zones = new Map<string, Zone>();
  for (const v of views) {
    const overview = v.id === "overview";
    if (v.lead) zones.set(v.lead.url, overview ? "lead" : "sectionLead");
    v.stories.forEach((s, i) => zones.set(s.url, overview ? "top" : i < lowRowFrom ? "row" : "lowRow"));
    for (const s of v.rest?.stories ?? []) zones.set(s.url, "lowRow");
    for (const s of v.followUps) zones.set(s.url, "followUp");
    for (const s of v.topics) zones.set(s.url, "topics");
  }
  return zones;
}

/** The headline that stands for a view: in the contents list, and as "Next: …". Not a joke, if there is another. */
export function firstTitle(v: FrontView): string {
  const stories = storiesIn(v);
  return (stories.find((s) => !s.flags?.satire) ?? stories[0])?.title ?? "";
}

/** The view after `id`, or null after the last. */
export function nextView(views: readonly FrontView[], id: ViewId): FrontView | null {
  const at = views.findIndex((v) => v.id === id);
  return at < 0 ? null : (views[at + 1] ?? null);
}

/** Whether the user is through with a view: every story in it read or sent away. As long as some wait unopened, only "Next" says so. */
export function isFinished(v: FrontView, settled: { has(url: string): boolean }): boolean {
  return leftOf(v.rest) === 0 && storiesIn(v).every((s) => settled.has(s.url));
}

/** The first inner view the user isn't through with, or null. */
export function firstOpen(views: readonly FrontView[], finished: { has(id: ViewId): boolean }): FrontView | null {
  return views.find((v) => v.id !== "overview" && !finished.has(v.id)) ?? null;
}

/** The videos "Watch all" plays: the short ones, in page order. */
export function queueOf(v: FrontView): StorySnapshot[] {
  const { queueMaxSeconds } = getConfig().ui.frontPage;
  return storiesIn(v).filter((s) => s.video && s.video.durationSec <= queueMaxSeconds);
}

// ---- words ------------------------------------------------------------------------

/** Calendar days from `then` to `now` on this device's clock; never negative. */
function daysBetween(then: number, now: number): number {
  const midnight = (t: number): number => new Date(t).setHours(0, 0, 0, 0);
  // Rounded: a day is 23 or 25 hours long when the clocks change.
  return Math.max(0, Math.round((midnight(now) - midnight(then)) / (24 * 60 * 60 * 1000)));
}

/**
 * When a story came out, as its edition says it: "14:05 Uhr", "gestern",
 * "Mittwoch", "18. Dezember"; one that is no news any more, with its year: "vom 7. Juni 2021". Seen from the edition's own time, so the words
 * never change while it is shown. "" for an unreadable date.
 */
export function storyTime(publishedAt: string, editionAt: number): string {
  const at = Date.parse(publishedAt);
  if (Number.isNaN(at)) return "";
  const s = getStrings().story.time;
  if (isOldStory(publishedAt, editionAt)) return format(s.old, { date: formatFullDate(at) });
  const days = daysBetween(at, editionAt);
  if (days === 0) return format(s.today, { time: formatTime(at) });
  if (days === 1) return s.yesterday;
  return days < 7 ? formatWeekday(at) : formatDate(at);
}

/** Whether an article was no news of the day any more when its edition was made (`ui.edition.oldAfterMs`). */
export const isOldStory = (publishedAt: string, editionAt: number): boolean => editionAt - Date.parse(publishedAt) > getConfig().ui.edition.oldAfterMs;

/** The day something was read: "Heute", "Gestern", "Mittwoch", "18. Dezember". */
export function dayLabel(at: number, now: number): string {
  const s = getStrings().saved;
  const days = daysBetween(at, now);
  if (days === 0) return s.today;
  if (days === 1) return s.yesterday;
  return days < 7 ? formatWeekday(at) : formatDate(at);
}

/** An edition in the list of editions: "Heute Mittag", "Gestern Abend", "Mittwochabend", "18. Dezember". */
export function editionDayLabel(e: { composedAt: number; daypart: Daypart }, now: number): string {
  const s = getStrings().edition.day;
  const day = editionDay(e.composedAt, now);
  if (day !== "older") return s[day][e.daypart];
  if (daysBetween(e.composedAt, now) >= 7) return formatDate(e.composedAt);
  return format(s.weekday[e.daypart], { weekday: formatWeekday(e.composedAt) });
}

/** The same inside a sentence: "von heute Mittag", "vom 18. Dezember". */
export function editionFrom(e: { composedAt: number; daypart: Daypart }, now: number): string {
  const s = getStrings().edition.from;
  const day = editionDay(e.composedAt, now);
  return day === "older" ? format(s.older, { date: formatDate(e.composedAt) }) : s[day][e.daypart];
}

/** "Abendausgabe"; an edition of another day is named by it: "Gestern Abend". */
export function editionName(e: { composedAt: number; daypart: Daypart }, now: number): string {
  const today = editionDay(e.composedAt, now) === "today";
  return today ? getStrings().edition.names[e.daypart] : editionDayLabel(e, now);
}

/** "Abendausgabe · Stand 17:05". */
export function editionLine(e: { composedAt: number; daypart: Daypart }, now: number): string {
  return format(getStrings().top.editionLine, { edition: editionName(e, now), time: formatTime(e.composedAt) });
}

/** "Auch bei taz, Der Spiegel und FAZ"; past a few names "und weiteren". */
export function alsoAt(outlets: readonly string[]): string {
  const s = getStrings().story;
  const { alsoMaxNames } = getConfig().ui.story;
  const names = outlets.map((o) => o.replace(/(?<![^\s])(\p{L})-/gu, "$1\u2011")); // "t-online" stays in one piece
  if (names.length <= alsoMaxNames) return format(s.alsoAt, { outlets: formatList(names) });
  return format(s.alsoAtMore, { outlets: names.slice(0, alsoMaxNames).join(", ") });
}
