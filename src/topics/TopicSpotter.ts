import type { TopicId } from "../domain/taxonomy.js";
import type { EntityIndex, TopicEntity } from "./EntityIndex.js";
import type { TopicsConfig } from "../config/topicsConfig.js";
import { getConfig } from "../config/Config.js";
import { foldKey } from "./tagText.js";

/**
 * Topics read out of a story's own words, for stories nobody tagged
 * (docs/TOPICS.md §10): the concepts of the shipped dictionary that its headline
 * names, and the people in the first sentence of its teaser. No statistics, no
 * model, no request: the same words give the same topics on every device.
 *
 * A wrong topic is worse than none — it teaches the app a wrong interest and may
 * hide the story — so every doubt means "not named":
 *
 *  - The dictionary says which concepts are too general for this ("a man", "the
 *    government") and which spellings mean something else in a sentence.
 *  - Names must be written like names; in German every topic is a noun with a capital.
 *  - A word of up to four letters must be an abbreviation in capitals (`minWordChars`),
 *    unless the topic is really called that ("Rom", not "who").
 *  - A subject right behind another one is the end of a longer English term: "IP Address
 *    Space" is about no space.
 *  - What is mostly a figure of speech in a headline (`needSupport`: "If your dog bites …")
 *    must be named twice, or beside something akin.
 *  - Of a German compound the end counts, as it says what the thing is ("Verkehrsunfall"), else a long
 *    beginning, which says what it is about ("Lawinengefahr") — in whole words, never by a syllable ("BUND" in "Bundesländer").
 *  - In a story about sport a town is mostly a team.
 *  - Whatever else the teaser mentions is too often a source, a venue or an example.
 *
 * Only in the story's own language, and that must be German or English, the two the
 * dictionary knows well: "Rat" in a French headline, or in one nobody can place, names
 * nothing. Which language it is, `pipeline/storyLanguage` has found out. Pure.
 */

export interface StoryText {
  title: string;
  /** Below the headline; "" if there is none. */
  teaser: string;
  /** The language these words are in (`NewsItem.lang`), which decides what they can mean; null = unknown. */
  language: string | null;
}

/** A topic a story's words name. */
export interface SpottedTopic {
  id: TopicId;
  /** The words, as they stand there. */
  spelling: string;
  where: "title" | "teaser";
  /** Only the beginning of a compound names it: what something is about or somebody does ("Pflegehelferin"). */
  isAttribute?: true;
}

type Knobs = TopicsConfig["inText"];
type Language = "de" | "en";

interface Token {
  text: string;
  key: string;
  /** The key without an English genitive: "Trump’s". */
  bare?: string;
  at: number;
  /** What stands before it: nothing but a space or a hyphen joins two words to a name. */
  before: "space" | "hyphen" | "other";
}

interface Hit extends SpottedTopic {
  entity: TopicEntity;
  at: number;
}

/** The topics `text` names, those of the headline first; at most `maxTopics`. */
export function spotTopics(index: EntityIndex, text: StoryText, cfg: Knobs = getConfig().topics.inText): SpottedTopic[] {
  const { language } = text;
  if (language !== "de" && language !== "en") return [];
  const title = hitsIn(index, text.title, language, "title", cfg);
  const [first = ""] = text.teaser.split(/(?<=[.!?]) /, 1);
  const below = hitsIn(index, first, language, "teaser", cfg);
  const sport = [...title, ...below].some((h) => isUnder(index, h.id, cfg.teamRoots));
  const found = new Map<TopicId, SpottedTopic>();
  const all = [...title, ...hitsIn(index, text.teaser, language, "teaser", cfg)];
  for (const { entity, id, spelling, where, isAttribute } of [...title, ...below]) {
    if (where === "teaser" && !cfg.teaserKinds.includes(entity.kind)) continue;
    if (cfg.needSupport.includes(id) && !isSupported(entity, all)) continue;
    if (sport && entity.kind === "place") continue;
    if (!found.has(id)) found.set(id, { id, spelling, where, ...(isAttribute ? { isAttribute } : {}) });
    // Named in full after all.
    else if (!isAttribute) delete found.get(id)!.isAttribute;
  }
  return [...found.values()].slice(0, cfg.maxTopics);
}

/**
 * Whether a headline names something that is too general for a topic, but tells news of a country from everything
 * else: "the government", "a court" (`TopicEntity.isNews`).
 */
export function namesNews(index: EntityIndex, title: string, language: string | null): boolean {
  return namesIn(index, title, language).some((id) => index.get(id)?.isNews);
}

/** Every concept a headline names, however general. For the dictionary's own build, too, which finds out what `isNews`. */
export function namesIn(index: EntityIndex, title: string, language: string | null): TopicId[] {
  if (language !== "de" && language !== "en") return [];
  return hitsIn(index, title, language, "title", getConfig().topics.inText, true).map((h) => h.id);
}

/** Whether a story names a topic more than once, or another one beside it that belongs to the same broader topic. */
function isSupported(entity: TopicEntity, hits: readonly Hit[]): boolean {
  return hits.filter((h) => h.id === entity.id).length > 1 || hits.some((h) => h.id !== entity.id && h.entity.parent !== null && h.entity.parent === entity.parent);
}

/** Whether a topic is one of `roots` or belongs under one. */
export function isUnder(index: EntityIndex, id: TopicId, roots: readonly TopicId[]): boolean {
  const seen = new Set<TopicId>();
  for (let at: TopicId | null | undefined = id; at && !seen.has(at); at = index.get(at)?.parent) {
    if (roots.includes(at)) return true;
    seen.add(at);
  }
  return false;
}

/** Whether a topic is one a story can be recognised by: known, and not too general. */
export function isTelling(index: EntityIndex, id: TopicId): boolean {
  const entity = index.get(id);
  return entity !== undefined && !isVague(entity);
}

/** Says too little to be worth reading out of a headline: "Politics", "society", "a man". */
const isVague = (entity: TopicEntity): boolean => entity.general === true;

/** Longest names first, none inside another. `withVague`: also what is too general. */
function hitsIn(index: EntityIndex, text: string, language: Language, where: SpottedTopic["where"], cfg: Knobs, withVague = false): Hit[] {
  const tokens = tokensOf(text);
  const stops = stopwords()[language];
  const hits: Hit[] = [];
  let lastSubjectEnd = -1;
  for (let i = 0; i < tokens.length; ) {
    let words = 1;
    let isKnown = false;
    for (let n = Math.min(cfg.maxNameWords, tokens.length - i); n >= 1; n--) {
      const run = tokens.slice(i, i + n);
      if (run.slice(1).some((t) => t.before === "other")) continue;
      const [first, last] = [run[0]!, run[n - 1]!];
      const spelling = text.slice(first.at, last.at + last.text.length);
      const isStop = (t: Token): boolean => stops.has(t.key) && capitals(t.text) < 2;
      // "The Verge" may start with an article; "in Dien…" isn't India.
      if (isStop(last) || (isStop(first) && !(n > 1 && cfg.articles.includes(first.key)))) continue;
      const keys = run.map((t) => t.key);
      let match = entityOf(index, keys.join(""), language, cfg);
      // "in der Europäischen Union", "aus den Vereinigten Staaten"
      if (!match && n > 1 && language === "de" && /e[mnr]$/.test(first.key)) {
        match = entityOf(index, [first.key.slice(0, -1), ...keys.slice(1)].join(""), language, cfg);
      }
      if (!match && last.bare) match = entityOf(index, [...keys.slice(0, -1), last.bare].join(""), language, cfg);
      if (!match) continue;
      const { entity } = match;
      if ((withVague || !isVague(entity)) && !isWritten(match, spelling, language, cfg, first.before === "hyphen")) continue;
      words = n; // also what is too general: "Deutsche Sprache" doesn't name Germany
      // "IP Address Space": the end of a term, not a second topic.
      const isTail = language === "en" && entity.kind === "subject" && first.before === "space" && lastSubjectEnd === first.at - 1;
      if (entity.kind === "subject") lastSubjectEnd = last.at + last.text.length;
      if ((withVague || !isVague(entity)) && !isTail) hits.push({ entity, id: entity.id, spelling, where, at: first.at });
      isKnown = true;
      break;
    }
    const own = tokens[i]!;
    const part = isKnown || language !== "de" ? undefined : partOf(index, own, cfg, withVague);
    if (part) hits.push({ ...part, id: part.entity.id, spelling: own.text, where, at: own.at });
    const country = where === "title" && hits.at(-1)?.at !== own.at ? adjectiveOf(index, own.text, language) : undefined;
    if (country) hits.push({ entity: country, id: country.id, spelling: own.text, where, at: own.at });
    i += words;
  }
  return hits;
}

function tokensOf(text: string): Token[] {
  const tokens: Token[] = [];
  let end = 0;
  for (const m of text.matchAll(/[\p{L}\p{N}]+(?:[.&'’][\p{L}\p{N}]+)*\.?/gu)) {
    // The dot of "U.S." belongs to it, the one after a sentence doesn't.
    const word = /^(?:\p{L}\.){2,}$/u.test(m[0]) ? m[0] : m[0].replace(/\.$/, "");
    const gap = text.slice(end, m.index);
    const before = /^\s+$/.test(gap) ? "space" : /^[-‑–]$/.test(gap) && end > 0 ? "hyphen" : "other";
    const bare = /^(.+)['’]s$/u.exec(word)?.[1];
    tokens.push({ text: word, key: foldKey(word), ...(bare ? { bare: foldKey(bare) } : {}), at: m.index, before });
    end = m.index + word.length;
  }
  return tokens;
}

/** A concept and the spelling of it that a text's words come to. */
interface Match {
  entity: TopicEntity;
  key: string;
}

/** The concept a key stands for in a text of this language, its endings cut as its kind allows; another language's names count too. */
function entityOf(index: EntityIndex, key: string, language: Language, { endings, minStem }: Knobs): Match | undefined {
  const own = index.inText(key, language);
  if (own !== undefined) return own ? { entity: own, key } : undefined;
  for (const { ending, kinds } of endings[language]) {
    const stem = key.slice(0, -ending.length);
    if (!key.endsWith(ending) || stem.length < minStem) continue;
    const entity = index.inText(stem, language);
    if (entity && (!kinds || kinds.includes(entity.kind))) return { entity, key: stem };
  }
  const other = index.inText(key, language === "de" ? "en" : "de");
  return other && other.kind !== "subject" ? { entity: other, key } : undefined;
}

/**
 * The subject in a German compound the dictionary doesn't have: its last word, else a long first one. Not where the whole
 * is known to mean something else, or several things.
 */
function partOf(index: EntityIndex, { text, key }: Token, cfg: Knobs, withVague: boolean): Pick<Hit, "entity" | "isAttribute"> | undefined {
  const { minFront, minEnd, minStart, minRest, endings, links, notAsEnd } = cfg.compounds;
  // "Gelsenkirchen" is a town, not churches.
  if (!/^\p{Lu}\p{Ll}/u.test(text) || index.inText(key, "de") !== undefined || index.countryByKey(key, "de")) return undefined;
  const isUsable = (entity: TopicEntity): boolean => entity.kind === "subject" && !index.isCountry(entity) && (withVague || !isVague(entity)) && !cfg.needSupport.includes(entity.id);
  const subject = (part: string): TopicEntity | undefined => {
    const entity = index.inText(part, "de");
    return entity && isUsable(entity) ? entity : undefined;
  };
  // The longest last word decides, whatever it is: an "Energierevolution" is a revolution, no evolution. And "über-", "unter-" make another verb of it.
  search: for (let at = minFront; at <= key.length - minEnd; at++) {
    const end = key.slice(at);
    for (const cut of ["", ...endings]) {
      const word = end.slice(0, end.length - cut.length);
      if (!end.endsWith(cut) || word.length < minEnd) continue;
      const entity = index.inText(word, "de");
      if (!entity) continue;
      if (isUsable(entity) && !notAsEnd.includes(word) && !stopwords().de.has(key.slice(0, at))) return { entity };
      break search;
    }
  }
  for (let at = key.length - minRest; at >= minStart; at--) {
    const start = key.slice(0, at);
    for (const link of ["", ...links]) {
      const word = start.slice(0, start.length - link.length);
      const entity = start.endsWith(link) && word.length >= minStart ? subject(word) : undefined;
      if (entity) return { entity, isAttribute: true };
    }
  }
  return undefined;
}

/** Whether the words are written the way one writes the topic, not something else that has the same letters. */
function isWritten({ entity, key }: Match, spelling: string, language: Language, cfg: Knobs, afterHyphen: boolean): boolean {
  const named = [entity.id, ...Object.values(entity.names)].map((n) => (n ?? "").replace(/\s*\(.*\)$/, "")).filter((n) => foldKey(n) === key);
  // "Nato" and "Nasa" are written like words by now, "Who" isn't the WHO.
  const isWord = named.some((n) => capitals(n) < 2) || (entity.kind === "org" && named.length > 0 && key.length >= cfg.minAcronymChars);
  if (foldKey(spelling).length < cfg.minWordChars && capitals(spelling) < 2 && !isWord) return false;
  if ((language === "de" || entity.kind !== "subject") && !/^\P{L}*\p{Lu}/u.test(spelling)) return false;
  // "Jean-Claude" is no chatbot.
  if (afterHyphen && cfg.neverAfterHyphen.includes(entity.kind)) return false;
  if (language !== "de") return true;
  // "Islamische Republik": part of a name, and "Further" is not Fürth.
  const lostUmlaut = named.length > 0 && named.every((n) => /[äöü]/i.test(n)) && !/[äöü]|[aou]e/i.test(spelling);
  return !/isch(?:e[mnrs]?)?$/.test(spelling) && !lostUmlaut;
}

/** "russischer" → Russia; "the Israeli government" → Israel. */
function adjectiveOf(index: EntityIndex, word: string, language: Language): TopicEntity | undefined {
  // German adjectives are written small, or they are part of a name; English ones never are.
  if (/^\p{Ll}/u.test(word) !== (language === "de")) return undefined;
  const key = foldKey(word);
  return index.byAdjective(language === "de" ? key.replace(/(isch)e[mnrs]?$/, "$1") : key, language);
}

const capitals = (text: string): number => (text.match(/\p{Lu}/gu) ?? []).length;

let source: unknown = null;
let known: Record<Language, Set<string>> | null = null;

/** The function words of both languages: the story matcher's lists, folded once per config object. */
function stopwords(): Record<Language, Set<string>> {
  const { languages } = getConfig().pipeline.storyClusterer;
  if (languages !== source || !known) {
    source = languages;
    const fold = (l: Language): Set<string> => new Set((languages[l]?.stopwords ?? []).map(foldKey));
    known = { de: fold("de"), en: fold("en") };
  }
  return known;
}
