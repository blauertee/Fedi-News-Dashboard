import type { NewsItem } from "../domain/models.js";
import type { Story } from "../ui/editionLogic.js";
import { atOnce, inSlices, type Steps } from "../util/breath.js";
import { getConfig } from "../config/Config.js";
import type { StoryClustererKnobs } from "../config/Config.js";
import { debug, isDebugEnabled } from "../util/debug.js";

/**
 * Finds items that are *obviously* the same story, so the front page shows an
 * event once and names the other outlets ("also at …") instead of repeating it.
 * A de-duplication aid, not a discovery feature: a missed pair costs a repeated
 * headline, a wrong one hides a story, so every doubt means "different".
 *
 * Pure and deterministic — no DOM, storage, network or clock, and the same items
 * in any order give the same stories. Only the item's own words are compared
 * (title, teaser, tags): TF-IDF vectors per language, cosine similarity, and a
 * list of conditions a pair must meet on top of it (`compare`). See
 * docs/ARCHITECTURE.md, "Same story". One thing goes before all of that: an article under a second address (`copiesOf`).
 *
 * How telling a word is depends on the day's news, so the words are weighed
 * against a pool. `storyMatcher(pool)` weighs them once and answers everything
 * else from there; that is what a caller with a pool should use:
 *
 *   const main = await primarySources(storage).list();
 *   const stories = storyMatcher(pool, { leadRank: outletRank(main) });
 *   compose(pool, previous, { now, cluster: stories.cluster, sameStory: stories.sameStory });
 */

/** Why two items are not the same story — the first condition they fail. */
export type Mismatch =
  | "language"
  | "format"
  | "window"
  /** One reports a turn of events (undone, called off, still ahead) the other knows nothing of. */
  | "turn"
  /** Told alike, but about another place, team or product (`elsewhere`). */
  | "elsewhere"
  | "title"
  | "rare"
  | "score"
  /** Alike enough, but it would have joined two groups that don't belong together. */
  | "group";

/** What the decision on a pair rests on; for debugging and tuning. */
export interface Comparison {
  same: boolean;
  /** Null when `same`. */
  mismatch: Mismatch | null;
  /** What is held against the threshold: the similarity, discounted (`scoreOf`). 0 if it never got that far. */
  score: number;
  /** Cosine similarity of the two texts, 0…1. */
  cosine: number;
  /** The score this pair would need (higher for two items of one outlet). */
  threshold: number;
  /** The language each was taken for; null if it couldn't be told. */
  languages: [string | null, string | null];
  /** The (shortened) words both have, most telling first, and those among them that are … */
  shared: string[];
  /** … rare in the pool, */
  sharedRare: string[];
  /** … or in both titles. */
  sharedTitle: string[];
  /** How many separate facts (see `facts`) those three lists come to. */
  facts: { all: number; rare: number; title: number };
}

export interface StoryMatcher {
  /** `items` grouped into stories: every address once, single items included. */
  cluster: (items: readonly NewsItem[]) => Story[];
  /** Whether two items of the pool are alike enough to be one story, or ended up in one. */
  sameStory: (a: NewsItem, b: NewsItem) => boolean;
  /** Whether the two by themselves are alike enough, whatever groups they ended up in. */
  alike: (a: NewsItem, b: NewsItem) => boolean;
  why: (a: NewsItem, b: NewsItem) => Comparison;
}

/** What a caller may add; none of it changes which items are one story. */
export interface MatcherOptions {
  /**
   * Which outlet's article should stand for a story: the lowest number leads.
   * For the user's main sources, `outletRank` (pipeline/outletIdentity.ts).
   * Must depend on nothing but the item. Default: no preference.
   */
  leadRank?: (item: NewsItem) => number;
}

/** Group `items` into stories, the words weighed against the items themselves. */
export function clusterStories(
  items: readonly NewsItem[],
  opts: MatcherOptions = {},
  cfg: StoryClustererKnobs = getConfig().pipeline.storyClusterer,
): Story[] {
  return storyMatcher(items, opts, cfg).cluster(items);
}

/**
 * Whether `clusterStories([a, b])` would be one story. Without a pool to weigh
 * the words against; prefer `storyMatcher(pool).sameStory` where there is one.
 */
export function sameStory(
  a: NewsItem,
  b: NewsItem,
  cfg: StoryClustererKnobs = getConfig().pipeline.storyClusterer,
): boolean {
  return storyMatcher([a, b], {}, cfg).sameStory(a, b);
}

/** The words and numbers behind `sameStory`; `pool` as for `storyMatcher`. */
export function why(
  a: NewsItem,
  b: NewsItem,
  cfg: StoryClustererKnobs = getConfig().pipeline.storyClusterer,
  pool: readonly NewsItem[] = [a, b],
): Comparison {
  return storyMatcher(pool, {}, cfg).why(a, b);
}

// ---- the matcher ----------------------------------------------------------------

/** An item as the comparison sees it. Tokens are numbers: places in the vocabulary. */
interface Doc {
  item: NewsItem;
  outlet: string;
  /** Published at (epoch ms); NaN if unreadable. */
  at: number;
  /** Null: in no language we know, so never compared. */
  language: string | null;
  /** A recurring format ("… in 100 seconds", a live blog): never compared. */
  format: boolean;
  /** The kinds of turns its title reports, and those it mentions at all: a bit per `turnPatterns`. */
  turns: { title: number; anywhere: number };
  /** Ascending. */
  tokens: number[];
  /** Per token, normalised to length 1. */
  weights: number[];
  title: Set<number>;
  /**
   * The title's words (shortened) that say what it is about: those written with
   * a capital — names, and German nouns. Of a kicker ("Handball: …") only what
   * the teaser takes up again, as it does with a place ("Duisburg: …").
   */
  names: string[];
  /** Those that name a place ("in Hamburg", "bei Kassel"; `placePattern`). */
  places: string[];
  /** Everything it says, folded, a space around every word. */
  text: string;
  /** What an article under another address has word for word (`copiesOf`); null: too little to tell it by. */
  copy: string | null;
  rare: Set<number>;
  /** Per token: those right after it somewhere in the title or the teaser. */
  followers: Map<number, number[]>;
}

/** Weigh the words of `pool` and find its stories. Everything returned answers from that. */
export function storyMatcher(
  pool: readonly NewsItem[],
  opts: MatcherOptions = {},
  cfg: StoryClustererKnobs = getConfig().pipeline.storyClusterer,
): StoryMatcher {
  return atOnce(matching(pool, opts, cfg));
}

/** The same without keeping a slow computer busy for long at a time: several hundred items take a moment. */
export function storyMatcherInSlices(
  pool: readonly NewsItem[],
  opts: MatcherOptions = {},
  cfg: StoryClustererKnobs = getConfig().pipeline.storyClusterer,
): Promise<StoryMatcher> {
  return inSlices(matching(pool, opts, cfg), cfg.sliceMs);
}

function* matching(
  pool: readonly NewsItem[],
  { leadRank = () => 0 }: MatcherOptions,
  cfg: StoryClustererKnobs,
): Steps<StoryMatcher> {
  const { docs, vocabulary } = yield* index(pool, cfg);
  const byUrl = new Map(docs.map((d, i) => [d.item.canonicalUrl, i]));
  const pairKey = (i: number, j: number): number => Math.min(i, j) * docs.length + Math.max(i, j);

  const pairs: { i: number; j: number; score: number }[] = [];
  for (const [i, j] of candidates(docs)) {
    const { mismatch, score } = compare(docs[i]!, docs[j]!, cfg);
    if (mismatch === null) pairs.push({ i, j, score });
    yield;
  }
  const alike = new Set(pairs.map((p) => pairKey(p.i, p.j)));
  const copies = copiesOf(docs);
  for (const [i, j] of copies) alike.add(pairKey(i, j));
  const groups = joined(group(docs, pairs, cfg), copies);

  const same = (a: NewsItem, b: NewsItem): boolean => {
    if (a.canonicalUrl === b.canonicalUrl) return true;
    const i = byUrl.get(a.canonicalUrl);
    const j = byUrl.get(b.canonicalUrl);
    if (i === undefined || j === undefined) return false;
    return groups[i] === groups[j] || alike.has(pairKey(i, j));
  };

  const stories = storiesOf(docs, groups);

  if (isDebugEnabled()) {
    debug.sample("clusters", {
      pool: docs.length,
      unknownLanguage: docs.filter((d) => d.language === null).length,
      formats: docs.filter((d) => d.format).length,
      alike: pairs.length,
      stories: stories
        .filter((members) => members.length > 1)
        .map((members) => members.map((d) => `${d.item.outletDomain}: ${d.item.title}`)),
    });
  }

  return {
    cluster: (items) => {
      const wanted = new Set(items.map((i) => i.canonicalUrl));
      const known = stories
        .map((members) => members.filter((d) => wanted.delete(d.item.canonicalUrl)))
        .filter((members) => members.length > 0)
        .map((members) => toStory(members.map((d) => d.item), leadRank));
      // Not in the pool, so nothing is known about them: stories of their own.
      return [...known, ...[...wanted].sort(byText).map((leadUrl) => ({ leadUrl, memberUrls: [] }))];
    },
    sameStory: same,
    alike: (a, b) => {
      const i = byUrl.get(a.canonicalUrl);
      const j = byUrl.get(b.canonicalUrl);
      return i !== undefined && j !== undefined && alike.has(pairKey(i, j));
    },
    why: (a, b) => {
      const i = byUrl.get(a.canonicalUrl);
      const j = byUrl.get(b.canonicalUrl);
      if (i === undefined || j === undefined) return why(a, b, cfg);
      return explain(docs[i]!, docs[j]!, vocabulary, same(a, b), groups[i] === groups[j], cfg);
    },
  };
}

// ---- words ----------------------------------------------------------------------

/** Lower case, umlauts and ß spelled out, other accents dropped: "Übergröße" = "uebergroesse". */
function fold(text: string): string {
  const lower = text.toLowerCase();
  if (!/[^\0-\x7f]/.test(lower)) return lower;
  return lower
    .replace(/[äöüß]/g, (c) => UMLAUTS[c]!)
    .normalize("NFKD")
    .replace(/\p{M}/gu, "");
}
const UMLAUTS: Record<string, string> = { ä: "ae", ö: "oe", ü: "ue", ß: "ss" };

const words = (text: string): string[] => fold(text).match(/[a-z0-9]+/g) ?? [];

/**
 * A word without its ending, cut to `prefixLength`: enough to match "Überschwemmungen"
 * with "Überschwemmung" and "Weihnachtsansprache" with "Weihnachtsbotschaft".
 */
function stem(word: string, endings: readonly string[], cfg: StoryClustererKnobs): string {
  if (isNumber(word)) return word;
  const ending = endings.find((e) => word.endsWith(e) && word.length - e.length >= cfg.minStemLength);
  return word.slice(0, Math.min(cfg.prefixLength, word.length - (ending?.length ?? 0)));
}

const CAPITALISED = /(?<![\p{L}\p{N}])\p{Lu}[\p{L}\p{N}]*/gu;

/** Starts with a digit: "115", "2027", "27x". */
const isNumber = (word: string): boolean => word.charCodeAt(0) < 58;

/** The configured word lists, folded, and the patterns, each as one expression for lower-case text. */
interface Lexicon {
  languages: { id: string; stopwords: Set<string>; common: Set<string>; endings: string[]; place: RegExp }[];
  kicker: RegExp;
  format: RegExp | null;
  turns: RegExp[];
  boilerplate: RegExp | null;
}

/** Prepared once per config: compiling the patterns costs more than using them. */
const lexicons = new WeakMap<StoryClustererKnobs, Lexicon>();

function lexiconOf(cfg: StoryClustererKnobs): Lexicon {
  const known = lexicons.get(cfg);
  if (known) return known;
  const anyOf = (patterns: readonly string[], flags: string): RegExp | null =>
    patterns.length === 0 ? null : new RegExp(patterns.map((p) => `(?:${p})`).join("|"), flags);
  const lexicon: Lexicon = {
    languages: Object.entries(cfg.languages).map(([id, l]) => {
      // The longest ending that fits is the one to drop.
      const endings = words(l.endings.join(" ")).sort((a, b) => b.length - a.length);
      return {
        id,
        endings,
        stopwords: new Set(words(l.stopwords.join(" "))),
        common: new Set(words(l.commonWords.join(" ")).map((w) => stem(w, endings, cfg))),
        place: new RegExp(l.placePattern, "gu"),
      };
    }),
    kicker: new RegExp(cfg.kickerPattern, "u"),
    format: anyOf(cfg.formatPatterns, "u"),
    turns: cfg.turnPatterns.map((p) => new RegExp(p, "u")),
    boilerplate: anyOf(cfg.boilerplatePatterns, "gu"),
  };
  lexicons.set(cfg, lexicon);
  return lexicon;
}

/** A word of the pool, looked up once however often it occurs. */
interface Word {
  text: string;
  /** Per language of the lexicon: whether it is a stopword there … */
  stops: boolean[];
  /** … and its token: undefined until needed, null if the word doesn't count. */
  tokens: (number | null | undefined)[];
}

/**
 * The language (its place in the lexicon) whose function words clearly dominate,
 * or null. A guess is enough: it only has to keep languages apart, and "can't
 * tell" just means "not grouped".
 */
function languageOf(texts: readonly (readonly Word[])[], lexicon: Lexicon, cfg: StoryClustererKnobs): number | null {
  let best: number | null = null;
  let most = 0;
  let second = 0;
  for (let l = 0; l < lexicon.languages.length; l++) {
    let hits = 0;
    for (const text of texts) for (const w of text) if (w.stops[l]) hits++;
    if (hits > most) {
      second = most;
      most = hits;
      best = l;
    } else if (hits > second) second = hits;
  }
  return most >= cfg.minLanguageHits && most >= second * cfg.languageLead ? best : null;
}

/** Which of `turnPatterns` the text matches, a bit each. */
function turnsIn(text: string, lexicon: Lexicon): number {
  return lexicon.turns.reduce((bits, pattern, i) => (pattern.test(text) ? bits | (1 << i) : bits), 0);
}

/** An item's words, before they are weighed against the others'. */
interface Parsed {
  item: NewsItem;
  /** Its place in the lexicon. */
  language: number | null;
  format: boolean;
  turns: Doc["turns"];
  title: number[];
  names: number[];
  named: number[];
  text: string;
  copy: string | null;
  teaser: number[];
  /** Per token: what its places in the item count for. */
  places: Map<number, number>;
}

function* index(pool: readonly NewsItem[], cfg: StoryClustererKnobs): Steps<{ docs: Doc[]; vocabulary: string[] }> {
  const lexicon = lexiconOf(cfg);
  const { languages } = lexicon;
  const known = new Map<string, Word>();
  const wordsOf = (text: string): Word[] =>
    words(text).map((w) => {
      const seen = known.get(w);
      if (seen) return seen;
      const word: Word = { text: w, stops: languages.map((l) => l.stopwords.has(w)), tokens: [] };
      known.set(w, word);
      return word;
    });

  // Tokens are numbered as they turn up; the items come in a fixed order, so
  // the numbers (and the rounding of every sum over them) don't depend on the pool's.
  const ids = new Map<string, number>();
  const tokenOf = (word: Word, l: number): number | null => {
    const { text } = word;
    if (word.stops[l] || text.length < (isNumber(text) ? cfg.minDigits : cfg.minWordLength)) return null;
    const token = stem(text, languages[l]!.endings, cfg);
    if (!ids.has(token)) ids.set(token, ids.size);
    return ids.get(token)!;
  };
  const tokensOf = (text: readonly Word[], l: number | null): number[] => {
    if (l === null) return [];
    const found: number[] = [];
    for (const w of text) {
      const token = w.tokens[l] === undefined ? (w.tokens[l] = tokenOf(w, l)) : w.tokens[l];
      if (token !== null) found.push(token);
    }
    return found;
  };

  const parse = (item: NewsItem): Parsed => {
    const headline = item.title.toLowerCase();
    const below = item.description.toLowerCase();
    const cut = lexicon.boilerplate ? below.replace(lexicon.boilerplate, " ") : below;
    const texts = [wordsOf(headline), wordsOf(below)] as const;
    // Stock phrases do say which language it is, often better than a bare headline.
    const language = languageOf(texts, lexicon, cfg);
    const title = tokensOf(texts[0], language);
    const teaser = tokensOf(cut === below ? texts[1] : wordsOf(cut), language);
    const capital = (text: string): number[] => tokensOf(wordsOf(text.match(CAPITALISED)?.join(" ") ?? ""), language);
    const kicker = lexicon.kicker.exec(item.title)?.[0] ?? "";
    const names = [...capital(kicker).filter((t) => teaser.includes(t)), ...capital(item.title.slice(kicker.length))];
    const named =
      language === null
        ? []
        : [...item.title.matchAll(languages[language]!.place)].flatMap((m) => tokensOf(wordsOf(m[1] ?? ""), language));
    // How often a word is repeated says nothing in a text this short; where it stands does.
    const places = new Map<number, number>();
    const add = (tokens: readonly number[], weight: number): void => {
      if (weight > 0) for (const t of new Set(tokens)) places.set(t, (places.get(t) ?? 0) + weight);
    };
    add(title, cfg.titleWeight);
    add(teaser, cfg.teaserWeight);
    if (item.tags.length > 0) add(tokensOf(wordsOf(item.tags.join(" ")), language), cfg.tagWeight);
    const format = lexicon.format?.test(headline) ?? false;
    const inTitle = turnsIn(headline, lexicon);
    const turns = { title: inTitle, anywhere: inTitle | turnsIn(below, lexicon) };
    const text = ` ${[...texts[0], ...texts[1], ...wordsOf(item.tags.join(" "))].map((w) => w.text).join(" ")} `;
    // The name of the format alone is the headline of every issue ("In 100 Sekunden"), and may come with the same line each time.
    const own = words(format ? headline.replace(lexicon.format!, " ") : headline).filter((w) => !isNumber(w) && w.length >= cfg.minWordLength).length;
    const copy = own >= cfg.copyMinTitleWords && texts[1].length > 0 ? texts.map((words) => words.map((w) => w.text).join(" ")).join(" | ") : null;
    return { item, language, title, names, named, text, copy, teaser, places, format, turns };
  };
  const parsed: Parsed[] = [];
  for (const item of unique(pool)) {
    parsed.push(parse(item));
    yield;
  }

  // Counted per language: "die" in an English headline is a different word.
  const vocabulary = [...ids.keys()];
  const counts = languages.map(() => ({ items: 0, having: new Uint32Array(vocabulary.length) }));
  for (const { language, places } of parsed) {
    if (language === null) continue;
    const count = counts[language]!;
    count.items += 1;
    for (const t of places.keys()) count.having[t]! += 1;
  }

  const weigh = ({ item, language, title, names, named, text, copy, teaser, places, format, turns }: Parsed): Doc => {
    const written = (tokens: readonly number[]): string[] => tokens.map((t) => vocabulary[t]!);
    const doc: Doc = {
      item,
      outlet: item.outletDomain.toLowerCase(),
      at: Date.parse(item.sourcePostCreatedAt),
      language: language === null ? null : languages[language]!.id,
      format,
      turns,
      tokens: [],
      weights: [],
      title: new Set(title),
      names: written(names),
      places: written(named),
      text,
      copy,
      rare: new Set(),
      followers: new Map(),
    };
    if (language === null || format) return doc;
    doc.tokens = [...places.keys()].sort((a, b) => a - b);
    const { items, having } = counts[language]!;
    const everyday = languages[language]!.common;
    let squares = 0;
    for (const t of doc.tokens) {
      const common = everyday.has(vocabulary[t]!);
      const rarity = Math.log((Math.max(items, cfg.minPoolSize) + 1) / (having[t]! + 0.5));
      const weight = places.get(t)! * rarity * (common ? cfg.commonWordFactor : 1);
      doc.weights.push(weight);
      squares += weight * weight;
      if (!common && having[t]! <= cfg.rareMaxItems) doc.rare.add(t);
    }
    const length = Math.sqrt(squares) || 1;
    doc.weights = doc.weights.map((w) => w / length);
    for (const run of [title, teaser]) {
      for (let i = 1; i < run.length; i++) {
        const after = doc.followers.get(run[i - 1]!);
        if (after) after.push(run[i]!);
        else doc.followers.set(run[i - 1]!, [run[i]!]);
      }
    }
    return doc;
  };
  const docs: Doc[] = [];
  for (const p of parsed) {
    docs.push(weigh(p));
    yield;
  }
  return { docs, vocabulary };
}

/** One item per address, in a fixed order — whichever way a pool lists duplicates. */
function unique(pool: readonly NewsItem[]): NewsItem[] {
  const byUrl = new Map<string, NewsItem>();
  const ordered = [...pool].sort(
    (a, b) =>
      byText(a.canonicalUrl, b.canonicalUrl) ||
      byText(a.sourcePostCreatedAt, b.sourcePostCreatedAt) ||
      byText(a.postUrl ?? "", b.postUrl ?? "") ||
      byText(a.title, b.title),
  );
  for (const item of ordered) if (!byUrl.has(item.canonicalUrl)) byUrl.set(item.canonicalUrl, item);
  return [...byUrl.values()];
}

// ---- pairs ----------------------------------------------------------------------

/** Pairs worth a comparison: those sharing at least one rare word. */
function candidates(docs: readonly Doc[]): [number, number][] {
  const withToken = new Map<number, number[]>();
  const pairs: [number, number][] = [];
  docs.forEach((d, j) => {
    if (d.language === null || d.format) return;
    const met = new Set<number>();
    for (const t of d.rare) {
      const others = withToken.get(t) ?? withToken.set(t, []).get(t)!;
      for (const i of others) met.add(i);
      others.push(j);
    }
    for (const i of met) pairs.push([i, j]);
  });
  return pairs;
}

/** What applies to a pair: an outlet reports on an event once, then follows up — which is another story. */
function limitsFor(a: Doc, b: Doc, cfg: StoryClustererKnobs): { threshold: number; windowMs: number } {
  return a.outlet === b.outlet
    ? { threshold: cfg.sameOutletThreshold, windowMs: cfg.sameOutletWindowMs }
    : { threshold: cfg.threshold, windowMs: cfg.windowMs };
}

/**
 * A pair is one story if all of this holds, cheapest first:
 *
 * - same known language, no recurring format, published close together, not one
 *   before and one after a turn of events (`turned`), and not the same kind of
 *   event in two places (`elsewhere`);
 * - enough shared rare facts, and enough facts in both titles (`facts`: a name is
 *   one fact, however many words it has, and never enough by itself);
 * - `score` reaches the threshold.
 *
 * One fact in both titles will do where the teasers share many rare ones
 * (`oneFactSimilarity`, `oneFactRare`). For near-copies (`certainThreshold`) headlines in mostly the same words, or one
 * containing the other, will do instead of several facts: an identical headline
 * is a single run of words. Alike teasers under different headlines won't.
 */
function compare(a: Doc, b: Doc, cfg: StoryClustererKnobs): { mismatch: Mismatch | null; score: number } {
  const { threshold, windowMs } = limitsFor(a, b, cfg);
  const no = (mismatch: Mismatch, score = 0): { mismatch: Mismatch; score: number } => ({ mismatch, score });
  if (a.language === null || a.language !== b.language) return no("language");
  if (a.format || b.format) return no("format");
  const apart = Math.abs(a.at - b.at) / windowMs;
  if (!(apart <= 1)) return no("window");
  if (turned(a, b)) return no("turn");
  const inTitles = both(a.title, b.title);
  if (inTitles.length === 0) return no("title");
  const alike = cosine(a, b);
  // What follows only ever lowers the score.
  if (alike < threshold) return no("score", alike);
  if (elsewhere(a, b, cfg)) return no("elsewhere", alike);
  const rare = facts(both(a.rare, b.rare), a, b, cfg);
  if (rare < cfg.minSharedRare) return no("rare", alike);
  const certain = alike >= cfg.certainThreshold;
  const score = certain ? alike : scoreOf(a, b, alike, rare, apart, cfg);
  const copied =
    certain && (sameWording(a, b) >= cfg.sameWordingShare || inTitles.length === Math.min(a.title.size, b.title.size));
  // Two newsrooms may headline one event differently; then the teasers have to agree on nearly all of it.
  const sameTeaser = alike >= cfg.oneFactSimilarity && rare >= cfg.oneFactRare;
  if (!copied && facts(inTitles, a, b, cfg) < (sameTeaser ? 1 : cfg.minSharedTitle)) return no("title", score);
  return score < threshold ? no("score", score) : { mismatch: null, score };
}

/**
 * "Trump vetoes the bill" and "Senate overrides Trump's veto" share nearly every
 * word, and are two events. The headline of the later one gives it away, if the
 * earlier article says nothing of the kind anywhere.
 */
function turned(a: Doc, b: Doc): boolean {
  return (a.turns.title & ~b.turns.anywhere) !== 0 || (b.turns.title & ~a.turns.anywhere) !== 0;
}

/**
 * "Black ice in Hamburg: many accidents" and "Black ice in Munich: many
 * accidents" are worded alike because such news always is. The more alike two
 * items are, the less their similarity says then; what tells them apart is that
 * each headline names something the other article doesn't mention at all:
 *
 * - each names a place ("in …", "near …") the other never does;
 * - or the headlines are mostly the same words, and each has a name or a noun of
 *   its own ("Kiel beats Flensburg" / "Magdeburg beats Flensburg"). Verbs don't
 *   count, being easily put another way, nor do numbers: a death toll rises.
 */
function elsewhere(a: Doc, b: Doc, cfg: StoryClustererKnobs): boolean {
  /** Whether something `from` names is new to `d`. */
  const newTo = (d: Doc, from: Doc, names: readonly string[]): boolean =>
    names.some((w) => !d.text.includes(` ${w}`) && !inCompound(d, from, w));
  if (newTo(b, a, a.places) && newTo(a, b, b.places)) return true;
  return sameWording(a, b) >= cfg.sameWordingShare && newTo(b, a, a.names) && newTo(a, b, b.names);
}

/** Share of the longer headline's words that the other one has too. */
function sameWording(a: Doc, b: Doc): number {
  return both(a.title, b.title).length / Math.max(a.title.size, b.title.size);
}

/**
 * Whether `d` has the word inside a longer one ("Brille" in "Kamerabrille") —
 * one that isn't in `from` as well: "Springen" is no news in "Skispringen", which
 * both are about.
 */
function inCompound(d: Doc, from: Doc, word: string): boolean {
  return d.text.includes(word) && d.text.split(" ").some((w) => w.includes(word) && !from.text.includes(` ${w} `));
}

/**
 * The cosine similarity, discounted for what makes a similarity misleading:
 *
 * - it rests on little. "Tesla" and "approval" alone make two short items 0.4
 *   alike; that says less than 0.4 made up of eight things in common. Words half
 *   the day's news has ("truce", "veto") say little too, so rare facts weigh more;
 * - a headline has words the other text never mentions: something else happened;
 * - they are hours apart: the later one is more likely a new development.
 */
function scoreOf(
  a: Doc,
  b: Doc,
  alike: number,
  rare: number,
  apart: number,
  cfg: StoryClustererKnobs,
): number {
  const all = facts(shared(a, b), a, b, cfg);
  const evidence = Math.min(1, (all + (cfg.rareFactWeight - 1) * rare) / cfg.enoughFacts);
  const covered = Math.min(coverage(a, b), coverage(b, a));
  return alike * evidence * Math.sqrt(covered) * (1 - cfg.apartDiscount * apart);
}

/** Share of the words in the title of `a` that `b` has somewhere. */
function coverage(a: Doc, b: Doc): number {
  return b.tokens.filter((t) => a.title.has(t)).length / a.title.size;
}

function both(a: ReadonlySet<number>, b: ReadonlySet<number>): number[] {
  return [...a].filter((t) => b.has(t));
}

function shared(a: Doc, b: Doc): number[] {
  const others = new Set(b.tokens);
  return a.tokens.filter((t) => others.has(t));
}

/**
 * How many separate things the shared words name. Words that follow each other in
 * both texts belong together: "Alice Weidel", "Red Cross" and "New York Times"
 * are one fact each, and two stories about the same person share no more than
 * that. Longer runs are more than a name: a shared phrase counts for each word
 * past `nameWords`.
 */
function facts(tokens: readonly number[], a: Doc, b: Doc, cfg: StoryClustererKnobs): number {
  const run = new Map(tokens.map((t) => [t, t]));
  const first = (t: number): number => (run.get(t) === t ? t : first(run.get(t)!));
  for (const x of tokens) {
    const inB = b.followers.get(x);
    if (!inB) continue;
    for (const y of a.followers.get(x) ?? []) {
      if (run.has(y) && inB.includes(y)) run.set(first(y), first(x));
    }
  }
  const length = new Map<number, number>();
  for (const t of tokens) length.set(first(t), (length.get(first(t)) ?? 0) + 1);
  return [...length.values()].reduce((n, words) => n + Math.max(1, words - cfg.nameWords + 1), 0);
}

/** Both token lists are ascending and the weights normalised, so this is one merge. */
function cosine(a: Doc, b: Doc): number {
  let sum = 0;
  for (let i = 0, j = 0; i < a.tokens.length && j < b.tokens.length; ) {
    const d = a.tokens[i]! - b.tokens[j]!;
    if (d === 0) sum += a.weights[i++]! * b.weights[j++]!;
    else if (d < 0) i++;
    else j++;
  }
  return sum;
}

function explain(
  a: Doc,
  b: Doc,
  vocabulary: readonly string[],
  same: boolean,
  grouped: boolean,
  cfg: StoryClustererKnobs,
): Comparison {
  const { mismatch, score } = compare(a, b, cfg);
  const weight = (d: Doc, t: number): number => d.weights[d.tokens.indexOf(t)]!;
  const common = shared(a, b).sort(
    (x, y) => weight(a, y) * weight(b, y) - weight(a, x) * weight(b, x) || x - y,
  );
  const rare = common.filter((t) => a.rare.has(t) && b.rare.has(t));
  const title = common.filter((t) => a.title.has(t) && b.title.has(t));
  const named = (tokens: readonly number[]): string[] => tokens.map((t) => vocabulary[t]!);
  const counted = (tokens: readonly number[]): number => facts(tokens, a, b, cfg);
  return {
    same,
    mismatch: same ? null : (mismatch ?? (grouped ? null : "group")),
    score,
    cosine: cosine(a, b),
    threshold: limitsFor(a, b, cfg).threshold,
    languages: [a.language, b.language],
    shared: named(common),
    sharedRare: named(rare),
    sharedTitle: named(title),
    facts: { all: counted(common), rare: counted(rare), title: counted(title) },
  };
}

// ---- stories --------------------------------------------------------------------

/**
 * Join pairs, best first. A pair joins its two groups only if *every* pair
 * across them is at least `linkSimilarity` alike, so a story can't drift from one
 * event to the next through articles about both — and an outlet has one article
 * in it, near-copies aside.
 * Returns the group of each doc.
 */
function group(
  docs: readonly Doc[],
  pairs: readonly { i: number; j: number; score: number }[],
  cfg: StoryClustererKnobs,
): number[] {
  const groupOf = docs.map((_, i) => i);
  const members = docs.map((_, i) => [i]);
  const linked = (i: number, j: number): boolean => {
    const a = docs[i]!;
    const b = docs[j]!;
    const { threshold, windowMs } = limitsFor(a, b, cfg);
    const enough = a.outlet === b.outlet ? threshold : cfg.linkSimilarity;
    return Math.abs(a.at - b.at) <= windowMs && !turned(a, b) && !elsewhere(a, b, cfg) && cosine(a, b) >= enough;
  };
  // `docs` is in address order, so the indices break ties the same way every time.
  const best = [...pairs].sort((a, b) => b.score - a.score || a.i - b.i || a.j - b.j);
  for (const { i, j } of best) {
    const a = groupOf[i]!;
    const b = groupOf[j]!;
    if (a === b || members[a]!.length + members[b]!.length > cfg.maxSize) continue;
    if (!members[a]!.every((x) => members[b]!.every((y) => linked(x, y)))) continue;
    for (const y of members[b]!) groupOf[y] = a;
    members[a]!.push(...members[b]!);
    members[b] = [];
  }
  return groupOf;
}

/**
 * An article under a second address: the same outlet, headline and teaser, word for word. Outlets rename the address of a page
 * they keep up to date, and posts link the old one and the new. That is no question of likeness, so none of the
 * conditions above is asked: not the language, not how long ago, nor whether it is a recurring format — each of its
 * issues has a line of its own ("Die Lage am Abend: Hollywoods letzter Titan"). A headline alone isn't enough: "Good morning, …" stands over
 * another text every day. Pairs with the first of each kind.
 */
function copiesOf(docs: readonly Doc[]): [number, number][] {
  const first = new Map<string, number>();
  const pairs: [number, number][] = [];
  docs.forEach((d, j) => {
    if (d.copy === null) return;
    const key = `${d.outlet} | ${d.copy}`;
    const i = first.get(key);
    if (i === undefined) first.set(key, j);
    else pairs.push([i, j]);
  });
  return pairs;
}

/** The groups with those of each pair made one: what is about the same article is about the same event. */
function joined(groups: readonly number[], pairs: readonly [number, number][]): number[] {
  const all = [...groups];
  for (const [i, j] of pairs) {
    const [to, from] = [all[i]!, all[j]!];
    if (to !== from) all.forEach((g, x) => g === from && (all[x] = to));
  }
  return all;
}

function storiesOf(docs: readonly Doc[], groups: readonly number[]): Doc[][] {
  const stories = new Map<number, Doc[]>();
  docs.forEach((d, i) => {
    const story = stories.get(groups[i]!);
    if (story) story.push(d);
    else stories.set(groups[i]!, [d]);
  });
  return [...stories.values()];
}

/**
 * The article that stands for the story, then the others: one per further outlet
 * first (they are what "also at …" names), newest first. The lead isn't flagged
 * as opinion, satire or paywalled while another isn't; of those it is the one of
 * the outlet the reader prefers (`MatcherOptions.leadRank`), then one with a
 * picture, then the most noticed.
 */
function toStory(items: readonly NewsItem[], leadRank: (item: NewsItem) => number): Story {
  const [lead, ...others] = [...items].sort((a, b) => preference(a, b, leadRank).order);
  const named = new Set([lead!.outletDomain]);
  const first: NewsItem[] = [];
  const again: NewsItem[] = [];
  for (const item of others.sort(newest)) {
    (named.has(item.outletDomain) ? again : first).push(item);
    named.add(item.outletDomain);
  }
  return { leadUrl: lead!.canonicalUrl, memberUrls: [...first, ...again].map((i) => i.canonicalUrl) };
}

const newest = (a: NewsItem, b: NewsItem): number =>
  byText(b.sourcePostCreatedAt, a.sourcePostCreatedAt) || byText(a.canonicalUrl, b.canonicalUrl);

/** What an article is preferred for, the first that makes a difference deciding. */
const PREFERENCES = {
  plain: (a, b) => Number(isFlagged(a)) - Number(isFlagged(b)),
  source: (a, b, leadRank) => leadRank(a) - leadRank(b),
  picture: (a, b) => Number(!a.imageUrl) - Number(!b.imageUrl),
  popularity: (a, b) => b.popularity - a.popularity,
  newest,
} satisfies Record<string, (a: NewsItem, b: NewsItem, leadRank: (item: NewsItem) => number) => number>;
export type Preference = keyof typeof PREFERENCES;
const PREFERENCE_ORDER = Object.keys(PREFERENCES) as Preference[];

/** Which of two articles stands for their story (`order` < 0: `a`), and what for. */
export function preference(a: NewsItem, b: NewsItem, leadRank: (item: NewsItem) => number): { order: number; by: Preference } {
  for (const by of PREFERENCE_ORDER) {
    const order = PREFERENCES[by](a, b, leadRank);
    if (order !== 0) return { order, by };
  }
  return { order: 0, by: "newest" };
}

function isFlagged({ flags }: NewsItem): boolean {
  return Boolean(flags?.opinion || flags?.satire || flags?.paywalled);
}

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
