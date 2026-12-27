import type { ContentKind, NewsItem, SectionId, StoryFlags, VideoInfo } from "../domain/models.js";
import type { TopicNames } from "../topics/topicNames.js";
import type { BlockKind, Daypart, Edition, Story } from "./editionLogic.js";
import { getConfig } from "../config/Config.js";
import { cameOutOn } from "../util/age.js";

/**
 * An edition with everything it takes to draw it: a copy of each story, made
 * when the edition was composed. The page is drawn from this alone, so it looks
 * the same however the pool moves on — opened again in a minute, after the pool
 * dropped a story, or as a past edition days later. Pure.
 */

/** Another outlet's article in a story ("Also in …"). */
export interface MemberSnapshot {
  url: string;
  title: string;
  outlet: string;
  /** When it came out, never later than the post (`util/age`); ISO 8601. */
  publishedAt: string;
}

/** What it takes to draw a story — and to save, play, steer and explain it. */
export interface StorySnapshot {
  url: string;
  title: string;
  description: string;
  /** The name the outlet is shown under. */
  outlet: string;
  outletDomain: string;
  imageUrl: string | null;
  /** When it came out, never later than the post (`util/age`); ISO 8601. */
  publishedAt: string;
  kind: ContentKind;
  /** Where it belongs (`Story.section`). */
  section?: SectionId;
  flags?: StoryFlags;
  video?: VideoInfo;
  /** The Fediverse post it came with, and the account that posted it (`user@instance`). */
  postUrl: string | null;
  postedBy?: string;
  topics: string[];
  tags: string[];
  members: MemberSnapshot[];
  /** Title of the story read earlier that this one continues. */
  follows?: string;
  /** The user's interests moved it up. */
  liked?: true;
  /** Only this followed hashtag brought it (`NewsItem.viaTag`). */
  viaTag?: string;
}

export interface PageBlock {
  kind: BlockKind;
  section?: SectionId;
  /** The big story of the view, by address; null when none may stand out (`EditionBlock.lead`). */
  lead?: string | null;
  /** The stories its view shows from the start, in page order. */
  stories: StorySnapshot[];
  /** What waits behind the line at its end. */
  rest?: PageRest;
}

/** How many more there are — and the first of them themselves, as many as somebody has opened (`EditionStore.loadRest`): never stored here. */
export interface PageRest {
  /** All of them, open or not. */
  count: number;
  stories?: StorySnapshot[];
}

/** The rest of an edition's sections, by view (`section`, or `more`). Most of an edition's stories, and seldom looked at: stored apart, read when wanted. */
export type EditionRest = Record<string, StorySnapshot[]>;
/** The view a block is, as `EditionRest` has it. */
export const viewOf = ({ kind, section }: Pick<PageBlock, "kind" | "section">): string => section ?? kind;

export interface EditionPage {
  id: string;
  composedAt: number;
  daypart: Daypart;
  /** The lead story's address, or null when none qualified. */
  lead: string | null;
  blocks: PageBlock[];
  /** `Edition.country`: what its `national` section is called. */
  country?: string;
  /** What its subjects are called (`topics/topicNames.subjectNames`). */
  names?: TopicNames;
}

/** The page of `edition` and what its sections have beyond it, the stories copied from the `pool` it was composed from. */
export function pageOf(
  edition: Edition,
  pool: readonly NewsItem[],
  nameOf: (item: NewsItem) => string,
  names?: TopicNames,
): { page: EditionPage; rest: EditionRest } {
  const { urlMaxChars } = getConfig().ui.edition.history;
  const items = new Map(pool.map((i) => [i.canonicalUrl, i]));
  const copies = (stories: readonly Story[]): StorySnapshot[] =>
    stories.flatMap((s) => {
      const item = items.get(s.leadUrl);
      return item && item.canonicalUrl.length <= urlMaxChars ? [snapshot(s, item, items, nameOf)] : [];
    });
  const rest: EditionRest = {};
  const blocks = edition.blocks.map((block): PageBlock => {
    const more = copies(block.rest);
    if (more.length > 0) rest[viewOf(block)] = more;
    return {
      kind: block.kind,
      ...(block.section ? { section: block.section } : {}),
      ...(block.lead !== undefined ? { lead: block.lead } : {}),
      stories: copies([...block.stories, ...block.overflow]),
      ...(more.length > 0 ? { rest: { count: more.length } } : {}),
    };
  });
  const { id, composedAt, daypart, lead, country } = edition;
  return { page: { id, composedAt, daypart, lead, blocks: blocks.filter((b) => b.stories.length > 0), ...(country ? { country } : {}), ...(names ? { names } : {}) }, rest };
}

/** The same page without a word of its rest: that couldn't be kept, and a line that leads nowhere is worse than none. */
export function withoutRest(page: EditionPage): EditionPage {
  return { ...page, blocks: page.blocks.map(({ rest: _, ...block }) => block) };
}

/** How many stories an edition has, those behind a line included. */
export function countOf(page: Pick<EditionPage, "blocks">): number {
  return page.blocks.reduce((n, b) => n + b.stories.length + (b.rest?.count ?? 0), 0);
}

function snapshot(
  story: Story,
  item: NewsItem,
  items: ReadonlyMap<string, NewsItem>,
  nameOf: (item: NewsItem) => string,
): StorySnapshot {
  const { titleMaxChars, urlMaxChars, teaserMaxChars } = getConfig().ui.edition.history;
  const short = (url: string | null): string | null => (url && url.length <= urlMaxChars ? url : null);
  // One article per further outlet: a second one of the same adds nothing to "Also in …".
  const named = new Set([nameOf(item)]);
  const members = story.memberUrls
    .flatMap((url) => items.get(url) ?? [])
    .filter((m) => m.canonicalUrl.length <= urlMaxChars && !named.has(nameOf(m)) && named.add(nameOf(m)))
    .map((m) => ({
      url: m.canonicalUrl,
      title: m.title.slice(0, titleMaxChars),
      outlet: nameOf(m),
      publishedAt: cameOutOn(m),
    }));
  return {
    url: item.canonicalUrl,
    title: item.title.slice(0, titleMaxChars),
    description: item.description.slice(0, teaserMaxChars),
    outlet: nameOf(item),
    outletDomain: item.outletDomain,
    // Whoever shared it put a warning on the picture: it isn't drawn, large or small.
    imageUrl: item.sensitive ? null : (short(item.imageUrl) ?? short(item.video?.poster ?? null)),
    publishedAt: cameOutOn(item),
    kind: item.kind,
    ...(story.section ? { section: story.section } : {}),
    ...(item.flags ? { flags: item.flags } : {}),
    ...(item.video ? { video: item.sensitive ? { ...item.video, poster: null } : item.video } : {}),
    postUrl: short(item.postUrl),
    ...postedBy(item),
    topics: item.topics,
    tags: item.tags,
    members,
    ...(story.follows !== undefined ? { follows: story.follows } : {}),
    ...(item.interestSignal >= getConfig().ui.story.likedThreshold ? { liked: true as const } : {}),
    ...(item.viaTag ? { viaTag: item.viaTag } : {}),
  };
}

function postedBy(item: NewsItem): { postedBy?: string } {
  if (item.viaTag) return {}; // a stranger: the page doesn't point at them
  const acct = Object.values(item.sharers).find((s) => s.acct)?.acct;
  return acct ? { postedBy: acct } : {};
}

/** A snapshot as the item the video player works with. */
export function asNewsItem(s: StorySnapshot): NewsItem {
  return {
    canonicalUrl: s.url,
    postUrl: s.postUrl,
    sharers: {},
    sourcePostCreatedAt: s.publishedAt,
    kind: s.kind,
    title: s.title,
    description: s.description,
    imageUrl: s.imageUrl,
    outletDomain: s.outletDomain,
    outletName: s.outlet,
    tags: s.tags,
    topics: s.topics,
    engagement: { favourites: 0, reblogs: 0 },
    popularity: 0,
    score: 0,
    interestSignal: 0,
    gatingTopic: null,
    read: false,
    ...(s.video ? { video: s.video } : {}),
    ...(s.section ? { section: s.section } : {}),
    ...(s.flags ? { flags: s.flags } : {}),
    ...(s.viaTag ? { viaTag: s.viaTag } : {}),
  };
}

/** The headline an edition is known by: its lead's. */
export function titleOf(page: Pick<EditionPage, "blocks" | "lead">): string {
  const stories = storiesOf(page);
  return (stories.find((s) => s.url === page.lead) ?? stories[0])?.title ?? "";
}

/** Every story of a page that is or can be on the screen, in page order: of the rest what was opened. */
export function storiesOf(page: Pick<EditionPage, "blocks">): StorySnapshot[] {
  return page.blocks.flatMap((b) => [...b.stories, ...(b.rest?.stories ?? [])]);
}
