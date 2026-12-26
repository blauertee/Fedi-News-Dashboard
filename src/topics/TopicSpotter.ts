import type { TopicId } from "../domain/taxonomy.js";
import type { EntityIndex, TopicEntity } from "./EntityIndex.js";
import type { TopicsConfig } from "../config/topicsConfig.js";
import { isSeedRoot } from "../domain/taxonomy.js";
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
 *  - In a story about sport a town is mostly a team.
 *  - Whatever else the teaser mentions is too often a source, a venue or an example.
 *
 * German and English only, the languages the dictionary knows well. Pure.
 */

export interface StoryText {
  title: string;
  /** Below the headline; "" if there is none. */
  teaser: string;
  /** Two-letter language of the page; null = unknown, then the words tell … */
  language: string | null;
  /** … unless the post says it is in a third one. (Whether it is German or English, posts get wrong: derstandard.at's all claim English.) */
  postLanguage?: string | null;
}

/** A topic a story's words name. */
export interface SpottedTopic {
  id: TopicId;
  /** The words, as they stand there. */
  spelling: string;
  where: "title" | "teaser";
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
  const language = languageOf(text);
  if (!language) return [];
  const title = hitsIn(index, text.title, language, "title", cfg);
  const [first = ""] = text.teaser.split(/(?<=[.!?]) /, 1);
  const below = hitsIn(index, first, language, "teaser", cfg);
  const sport = [...title, ...below].some((h) => isUnder(index, h.id, cfg.teamRoots));
  const found = new Map<TopicId, SpottedTopic>();
  for (const { entity, id, spelling, where } of [...title, ...below]) {
    if (where === "teaser" && !cfg.teaserKinds.includes(entity.kind)) continue;
    if (sport && entity.kind === "place") continue;
    if (!found.has(id)) found.set(id, { id, spelling, where });
  }
  return [...found.values()].slice(0, cfg.maxTopics);
}

/** Whether a topic is one of `roots` or belongs under one. */
function isUnder(index: EntityIndex, id: TopicId, roots: readonly TopicId[]): boolean {
  const seen = new Set<TopicId>();
  for (let at: TopicId | null | undefined = id; at && !seen.has(at); at = index.get(at)?.parent) {
    if (roots.includes(at)) return true;
    seen.add(at);
  }
  return false;
}

/** Whether a topic is one a story can be recognised by: known, no root, and not too general. */
export function isTelling(index: EntityIndex, id: TopicId): boolean {
  const entity = index.get(id);
  return entity !== undefined && !isVague(entity);
}

/** Says too little to be worth reading out of a headline. */
const isVague = (entity: TopicEntity): boolean => entity.general === true || isSeedRoot(entity.id);

/** Longest names first, none inside another. */
function hitsIn(index: EntityIndex, text: string, language: Language, where: SpottedTopic["where"], cfg: Knobs): Hit[] {
  const tokens = tokensOf(text);
  const stops = stopwords()[language];
  const hits: Hit[] = [];
  for (let i = 0; i < tokens.length; ) {
    let words = 1;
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
      if (!isVague(entity) && !isWritten(match, spelling, language, cfg, first.before === "hyphen")) continue;
      words = n; // also what is too general: "Deutsche Sprache" doesn't name Germany
      if (!isVague(entity)) hits.push({ entity, id: entity.id, spelling, where, at: first.at });
      break;
    }
    const own = tokens[i]!;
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

/** The language of the page if it is one we read; if the page didn't say, the one most of the text's small words belong to. */
function languageOf({ title, teaser, language, postLanguage }: StoryText): Language | null {
  const isRead = (l: string): l is Language => l === "de" || l === "en";
  if (language) return isRead(language) ? language : null;
  if (postLanguage && !isRead(postLanguage)) return null;
  const { minLanguageHits, languageLead } = getConfig().pipeline.storyClusterer;
  const stops = stopwords();
  const keys = `${title} ${teaser}`.split(/[^\p{L}]+/u).map(foldKey);
  const [de, en] = (["de", "en"] as const).map((l) => keys.filter((k) => stops[l].has(k)).length) as [number, number];
  if (Math.max(de, en) < minLanguageHits || Math.max(de, en) < languageLead * Math.min(de, en)) return null;
  return de > en ? "de" : "en";
}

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
