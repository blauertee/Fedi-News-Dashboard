import type { HashtagSpecificityKnobs } from "../config/hashtagConfig.js";

/**
 * Is a topic narrow enough to follow its hashtag? (docs/HASHTAG-FOLLOW.md §2.) Pure
 * functions of what the user's own sources publish. Each test below was checked
 * against real outlet posts; none is a word list except the last one.
 */

/**
 * A hashtag as Mastodon compares hashtags: folded to plain letters, lower case,
 * without separators (`#KünstlicheIntelligenz` and `kunstlicheintelligenz` are one
 * tag on every server).
 */
export function tagKey(name: string): string {
  if (/^[a-z0-9]*$/.test(name)) return name; // already one, as most are
  return name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/ß/g, "ss")
    .replace(/ø/g, "o")
    .replace(/æ/g, "ae")
    .replace(/œ/g, "oe")
    .replace(/ł/g, "l")
    .replace(/[^\p{L}\p{N}]/gu, "");
}

/** Whether a name can stand after a `#`: letters, digits and underscores, not digits alone. */
export function isHashtag(name: string): boolean {
  return /^[\p{L}\p{M}\p{N}_]+$/u.test(name) && /\p{L}/u.test(name);
}

export type BroadReason =
  | "noHashtag"
  | "malformed"
  | "dated"
  | "stoplisted"
  | "seedRoot"
  | "rubric"
  | "umbrella"
  | "broad"
  | "outletBrand"
  | "singleOutlet"
  | "rareInPool"
  | "smallPool";

/** One topic as the user's own sources use it. */
export interface PoolTopic {
  /** The topic layer's id: noted with a tag that is followed. */
  id: string;
  /** Stories carrying it, recent ones counting more (`topics/tagStatistics.fade`). */
  df: number;
  /** Outlets that used it, and the busiest one's share of those stories. */
  outlets: number;
  topShare: number;
  /** The hashtag to ask the server for, as it was written; null if none was ever seen. */
  hashtag: string | null;
  /** The keys of its hashtag and of its proper name (`ki`, `kunstlicheintelligenz`). */
  names: readonly string[];
}

/** What is known about the user's pool, prepared once per evaluation. Topics go by the key of their hashtag. */
export interface PoolView {
  /** Stories observed, faded like the topics' own counts. */
  n: number;
  topics: ReadonlyMap<string, PoolTopic>;
  /** Every spelling seen, and the names the dictionary knows, folded -> the topic it belongs to. */
  spellings: ReadonlyMap<string, string>;
  /** URL section name -> outlets that use it. */
  rubrics: Readonly<Record<string, readonly string[]>>;
  /** Tag keys that are an outlet's name. */
  brands: ReadonlySet<string>;
  /** Keys of the topic tree's fixed roots. */
  roots: ReadonlySet<string>;
}

export function poolView(
  counts: Pick<PoolView, "n" | "topics" | "spellings">,
  rubrics: PoolView["rubrics"],
  outletDomains: Iterable<string>,
  roots: PoolView["roots"] = new Set(),
): PoolView {
  const { n, topics, spellings } = counts;
  return { n, topics, spellings, rubrics, brands: new Set([...outletDomains].flatMap(brandKeys)), roots };
}

/**
 * Why a topic's hashtag must not be followed, judged by the user's own pool alone;
 * empty = narrow. All reasons are returned, so that they can be looked at.
 *
 *  - **noHashtag** — nobody the user follows writes it as a hashtag: nothing is made up.
 *  - **rubric** — at least `rubricOutlets` outlets use the word as a section of
 *    their site (`/politik/`, `/panorama/`, `/video/`). What newsrooms file
 *    under is a drawer, not a subject.
 *  - **umbrella** — the stem of many other tags (`klima` in Klimawandel,
 *    Klimaschutz, Klimaanpassung …): there is always a more specific one.
 *  - **broad** — on more than `maxShare` of all stories.
 *  - **outletBrand / singleOutlet** — an outlet's name, or a topic (almost) only one
 *    outlet uses: a programme, a format, a house style.
 */
export function broadReasons(key: string, pool: PoolView, knobs: HashtagSpecificityKnobs): BroadReason[] {
  const reasons: BroadReason[] = [];
  const add = (when: boolean, reason: BroadReason): void => {
    if (when) reasons.push(reason);
  };
  const topic = pool.topics.get(key);
  const names = topic?.names ?? [key];
  const any = (test: (name: string) => boolean): boolean => names.some(test);
  const stopped = new Set(knobs.stoplist.map(tagKey));
  add(!topic?.hashtag, "noHashtag");
  add(key.length < knobs.minLength || key.length > knobs.maxLength || !/\p{L}/u.test(key), "malformed");
  add(/\d{2,}$/.test(key) || /(?:19|20)\d\d/.test(key), "dated");
  add(any((k) => stopped.has(k)), "stoplisted");
  add(any((k) => pool.roots.has(k)), "seedRoot");
  add(any((k) => Object.hasOwn(pool.rubrics, k) && pool.rubrics[k]!.length >= knobs.rubricOutlets), "rubric");
  add(any((k) => compoundsOf(k, pool.spellings, key, knobs).length >= knobs.umbrellaCompounds), "umbrella");
  const df = topic?.df ?? 0;
  add(pool.n < knobs.minPool, "smallPool");
  add(df < knobs.minDf, "rareInPool");
  add(pool.n > 0 && df / pool.n > knobs.maxShare, "broad");
  add(any((k) => pool.brands.has(k)), "outletBrand");
  add(df >= knobs.minDf && (topic!.outlets < 2 || topic!.topShare > knobs.maxOutletShare), "singleOutlet");
  return reasons;
}

/**
 * Spellings built on `word` as their first or last part (`klima` → `klimawandel`),
 * run-together headlines left out, and those of the topic itself (`own`): another way
 * to write it is no narrower subject.
 */
export function compoundsOf(
  word: string,
  spellings: ReadonlyMap<string, string>,
  own: string,
  knobs: HashtagSpecificityKnobs,
): string[] {
  const { umbrellaMinLength, umbrellaMinExtra, umbrellaMaxExtra } = knobs;
  if (word.length < umbrellaMinLength) return [];
  const out: string[] = [];
  for (const [spelling, topic] of spellings) {
    const extra = spelling.length - word.length;
    if (extra < umbrellaMinExtra || extra > umbrellaMaxExtra || topic === own) continue;
    if (spelling.startsWith(word) || spelling.endsWith(word)) out.push(spelling);
  }
  return out;
}

/** The section names in an article's address: its folders, without numbers, dates and the page itself. */
export function rubricsOf(url: string): string[] {
  let path: string;
  try {
    path = decodeURIComponent(new URL(url).pathname);
  } catch {
    return [];
  }
  const folders = path.split("/").filter(Boolean).slice(0, -1);
  return [...new Set(folders.map(tagKey).filter((k) => /^\p{L}+$/u.test(k)))];
}

/** How an outlet's name reads as a tag: `tagesschau.de` → `tagesschau`, `tagesschaude`. */
export function brandKeys(domain: string): string[] {
  const labels = domain.toLowerCase().split(".");
  if (labels.length < 2) return [];
  const name = labels[labels.length - 2]!;
  return [tagKey(name), tagKey(name + labels[labels.length - 1]!), tagKey(labels[0]!)].filter((k) => k.length > 1);
}
