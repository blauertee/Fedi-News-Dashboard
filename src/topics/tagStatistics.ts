import type { TopicId } from "../domain/taxonomy.js";
import type { TopicsConfig } from "../config/topicsConfig.js";

/**
 * What the counts alone can tell (docs/TOPICS.md §3.3): which unknown tags are
 * an outlet's house style, which are topics, and which topics go together. Pure
 * functions of the counts — the same counts in any order give the same answer.
 *
 * They deliberately don't derive a hierarchy. On 260 hand-checked links, "nearly
 * always tagged together" named a sensible broader topic in 40 % of the cases,
 * and no test of significance did better: the coincidences are significant too.
 */

export interface CoData {
  /** Items observed (the `N` for idf). Like every count here it fades (`fade`), so it is a weight, not an integer. */
  n: number;
  /** df(t): items carrying topic t. */
  df: Record<TopicId, number>;
  /** co(a,b): items carrying both, keyed by the unordered pair (`pairKey`). */
  co: Record<string, number>;
  /** Items observed per outlet. */
  outlets: Record<string, number>;
  /** The language each outlet writes in, as its pages say. */
  languages: Record<string, string>;
  /** Items of each outlet carrying topic t. */
  by: Record<TopicId, Record<string, number>>;
  /** How topic t was written, and how often. */
  spelled: Record<TopicId, Record<string, number>>;
  /** Which hashtags stood for topic t on the outlets' posts, and how often: what a server can be asked for. */
  hashtags: Record<TopicId, Record<string, number>>;
  /** The day (since the epoch) the counts were last faded; 0 = never counted. */
  day: number;
}

export function emptyData(): CoData {
  return { n: 0, df: {}, co: {}, outlets: {}, languages: {}, by: {}, spelled: {}, hashtags: {}, day: 0 };
}

export const pairKey = (a: TopicId, b: TopicId): string => (a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`);

export function pairOf(key: string): [TopicId, TopicId] {
  const [a = "", b = ""] = key.split("\u0000");
  return [a, b];
}

/**
 * Let the counts lose half their weight every `halfLifeDays`, and drop what has
 * faded to nothing. Keeps the vocabulary bounded by what is in the news now
 * instead of by everything ever seen; ratios (df/N) are unaffected.
 */
export function fade(data: CoData, today: number, knobs: TopicsConfig["statistics"]): void {
  const days = data.day === 0 ? 0 : today - data.day;
  data.day = today;
  if (days <= 0) return;
  const factor = 0.5 ** (days / knobs.halfLifeDays);
  const shrink = (counts: Record<string, number>): void => {
    for (const [k, c] of Object.entries(counts)) {
      const left = Math.round(c * factor * 100) / 100;
      if (left < knobs.minCount) delete counts[k];
      else counts[k] = left;
    }
  };
  data.n = Math.round(data.n * factor * 100) / 100;
  shrink(data.df);
  shrink(data.co);
  shrink(data.outlets);
  for (const outlet of Object.keys(data.languages)) if (!(outlet in data.outlets)) delete data.languages[outlet];
  for (const nested of [data.by, data.spelled, data.hashtags]) {
    for (const [t, counts] of Object.entries(nested)) {
      shrink(counts);
      if (!(t in data.df) || Object.keys(counts).length === 0) delete nested[t];
    }
  }
}

/** How many outlets use a topic, and what share of the busiest one's stories carry it. */
function usage(data: CoData, id: TopicId): { outlets: number; topShare: number; topStories: number } {
  const by = Object.entries(data.by[id] ?? {});
  let topShare = 0;
  let topStories = 0;
  for (const [outlet, count] of by) {
    const stories = data.outlets[outlet] ?? count;
    if (count / stories > topShare) {
      topShare = count / stories;
      topStories = stories;
    }
  }
  return { outlets: by.length, topShare, topStories };
}

/**
 * House style: a tag nobody else has heard of (`known` says who has), that one
 * outlet alone puts on a good part of everything it publishes — a column, a
 * layout switch, a slogan. A real subject is either known, or taken up by a
 * second outlet, or an exception even where it comes from.
 */
export function isHouseStyle(
  data: CoData,
  id: TopicId,
  known: (id: TopicId) => boolean,
  knobs: TopicsConfig["statistics"],
): boolean {
  if (known(id)) return false;
  const { outlets, topShare, topStories } = usage(data, id);
  return outlets === 1 && topStories >= knobs.boilerplateMinStories && topShare >= knobs.boilerplateShare;
}

/**
 * The topics worth showing and learning: seen often enough, and — unless the
 * dictionary knows them — used by several outlets, or persistently by one that
 * doesn't put them on everything. Sorted, so nothing depends on arrival order.
 */
export function vocabulary(data: CoData, known: (id: TopicId) => boolean, topics: TopicsConfig): TopicId[] {
  const knobs = topics.statistics;
  return Object.keys(data.df)
    .filter((id) => {
      const df = data.df[id]!;
      if (df < topics.MIN_TAG_DF) return false;
      // Counts without an outlet (none was given) can't be judged by outlets.
      if (known(id) || !data.by[id]) return true;
      if (isHouseStyle(data, id, known, knobs)) return false;
      return usage(data, id).outlets >= knobs.minOutlets || df >= knobs.minDfOneOutlet;
    })
    .sort();
}

/**
 * Topics that keep the same company: more stories in common than each outlet's
 * own tagging habits explain. The correction matters — a site that puts "Politik"
 * on every page would otherwise be "related" to all of them. Best first.
 */
export function relatedTopics(
  data: CoData,
  ids: ReadonlySet<TopicId>,
  knobs: TopicsConfig["statistics"]["related"],
): Map<TopicId, TopicId[]> {
  const found = new Map<TopicId, { id: TopicId; lift: number }[]>();
  for (const [key, together] of Object.entries(data.co)) {
    if (together < knobs.minTogether) continue;
    const [a, b] = pairOf(key);
    if (!ids.has(a) || !ids.has(b)) continue;
    let expected = 0;
    let shared = 0;
    for (const [outlet, inA] of Object.entries(data.by[a] ?? {})) {
      const inB = data.by[b]?.[outlet];
      if (!inB) continue;
      shared++;
      expected += (inA * inB) / (data.outlets[outlet] ?? Math.max(inA, inB));
    }
    if (shared < knobs.minOutlets) continue;
    const lift = together / Math.max(expected, 1e-9);
    if (lift < knobs.minLift) continue;
    for (const [from, to] of [[a, b], [b, a]] as const) {
      (found.get(from) ?? found.set(from, []).get(from)!).push({ id: to, lift });
    }
  }
  const out = new Map<TopicId, TopicId[]>();
  for (const [id, list] of found) {
    list.sort((x, y) => y.lift - x.lift || (x.id < y.id ? -1 : 1));
    out.set(id, list.slice(0, knobs.max).map((x) => x.id));
  }
  return out;
}

/** The most usual way a topic is written; a proper spelling ("Sicherheitslücken") beats a hashtag's ("sicherheitslucken"). */
export function bestSpelling(counts: Record<string, number> | undefined): string | null {
  const score = (s: string): number => (/\p{Lu}/u.test(s) ? 2 : 0) + (/[^\x00-\x7F]/.test(s) ? 1 : 0) + (/\s/.test(s) ? 1 : 0);
  return (
    Object.entries(counts ?? {}).sort((a, b) => score(b[0]) - score(a[0]) || b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0] ?? null
  );
}
