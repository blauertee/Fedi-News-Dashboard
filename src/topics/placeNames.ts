import type { EntityIndex, TopicEntity } from "./EntityIndex.js";
import { getConfig } from "../config/Config.js";
import { foldKey, umlautKey } from "./tagText.js";

/**
 * Which countries a text or a label is about, by the shipped dictionary (docs/TOPICS.md §11):
 * the places it names, the people and institutions that belong to one, a country's adjective.
 * No list of places is written down anywhere else. Pure.
 */

/** Codes that say "not at home", whichever country home is. */
export const EVERYWHERE = "*";

export interface NameHit<T> {
  value: T;
  /** The words, as they stand there. */
  spelling: string;
  at: number;
}

/** A run of words that may be a name. */
export interface NameRun {
  key: string;
  spelling: string;
  words: number;
  /** Joined to another word by a hyphen: "Ulm-Prozess". */
  hyphen: boolean;
}

/**
 * The names in a text, longest first and none inside another. `find` says what a run of words
 * stands for: a value, null for a name that is something else ("Sachsen-Anhalt" is not Sachsen), or
 * undefined if it is none. With `anyCase` a name may be written small, as in addresses and labels.
 */
export function scanNames<T>(text: string, maxWords: number, find: (run: NameRun) => T | null | undefined, anyCase = false): NameHit<T>[] {
  const tokens = [...text.matchAll(/[\p{L}\p{N}]+(?:[.'’][\p{L}\p{N}]+)*/gu)].map((m) => ({ text: m[0], at: m.index, end: m.index + m[0].length }));
  const hits: NameHit<T>[] = [];
  for (let i = 0; i < tokens.length; ) {
    let taken = 1;
    for (let n = Math.min(maxWords, tokens.length - i); n >= 1; n--) {
      const [first, last] = [tokens[i]!, tokens[i + n - 1]!];
      const spelling = text.slice(first.at, last.end);
      if (n > 1 && /[^\p{L}\p{N}\s'’.‑-]/u.test(spelling)) continue;
      if (!anyCase && !/^\p{Lu}/u.test(spelling)) continue;
      const hyphen = /[\p{L}\p{N}][-‑]$/u.test(text.slice(0, first.at)) || /^[-‑][\p{L}\p{N}]/u.test(text.slice(last.end));
      const value = find({ key: foldKey(spelling), spelling, words: n, hyphen });
      if (value === undefined) continue;
      if (value !== null) hits.push({ value, spelling, at: first.at });
      taken = n;
      break;
    }
    i += taken;
  }
  return hits;
}

/** The dictionary's concept for a run of words, a genitive or plural s aside; null if the word is ambiguous. */
export function entityNamed(index: EntityIndex, key: string, languages: readonly string[]): TopicEntity | null | undefined {
  for (const language of languages) {
    const own = index.inText(key, language);
    if (own !== undefined) return own;
    const short = withoutS(key);
    const cut = short === null ? undefined : index.inText(short, language);
    if (cut) return cut;
  }
  return undefined;
}

/** One mention of something that belongs to a country (or several). */
export interface CountryMention {
  codes: readonly string[];
  /** A place, or a country's adjective: no person or institution. */
  isPlace: boolean;
  /** Something of politics: a government, a party, a politician, an army. A film star says little of where a story belongs. */
  isPolitical: boolean;
  /** The words, as they stand there. */
  spelling: string;
  /** Only an adjective or the name of a people ("chinesische"). */
  isAdjective?: true;
  /** The country itself, not a town or a Land in it. */
  isWhole?: true;
}

/** Every place, person and institution of a known country that a headline names. */
export function countriesIn(index: EntityIndex, text: string, language: string | null): CountryMention[] {
  const languages = languagesOf(language);
  const hits = scanNames(text, getConfig().topics.places.maxNameWords, ({ key, spelling }) => mentionOf(index, key, languages, spelling));
  // "russische", "Deutsche"; in English only with its capital.
  const adjectives = [...text.matchAll(/\p{L}+/gu)].flatMap(([word]) => {
    const key = foldKey(word);
    const theirs = (l: string): readonly string[] | undefined => {
      const entity = index.byAdjective(l === "de" ? key.replace(/(isch)e[mnrs]?$/, "$1") : key, l);
      return entity ? index.countriesOf(entity) : index.countryOfPeople(demonymStem(key, l), l);
    };
    const codes = (languages.includes("de") && theirs("de")) || (/^\p{Lu}/u.test(word) && theirs("en"));
    return codes ? [{ codes, isPlace: true, isPolitical: false, spelling: word, isAdjective: true as const }] : [];
  });
  return [...hits.map((h) => h.value), ...adjectives].filter((m) => m.codes.length > 0);
}

/**
 * The country a label names — a rubric, a folder of the address, a tag —, with the words around
 * it left aside ("us-news", "Krieg in der Ukraine"); null if it names none or several.
 */
export function countryOfLabel(index: EntityIndex, label: string, language: string | null): readonly string[] | null {
  const languages = languagesOf(language);
  // Addresses write the umlauts out: `/koeln/`.
  const key = foldKey(label);
  const known = index.find(label, language);
  const whole = known ? toMention(index, known, label) : (mentionOf(index, key, languages, label) ?? mentionOf(index, umlautKey(key) ?? key, languages, label));
  if (whole && (whole.isPlace || whole.isPolitical) && whole.codes.length > 0) return whole.codes;
  if (known && !whole?.isPolitical) return null; // a war is called after the country it is in
  const parts = scanNames(label, getConfig().topics.places.maxNameWords, ({ key }) => {
    const entity = entityNamed(index, key, languages);
    return entity && index.isCountry(entity) ? index.countriesOf(entity) : undefined;
  }, true).map((h) => h.value);
  return parts.length === 1 ? parts[0]! : null;
}

function mentionOf(index: EntityIndex, key: string, languages: readonly string[], spelling: string): CountryMention | null | undefined {
  const entity = entityNamed(index, key, languages);
  if (entity) return toMention(index, entity, spelling);
  if (entity === null) return null;
  for (const language of languages) {
    const own = index.countryByKey(key, language) ?? index.countryByKey(withoutS(key) ?? "", language);
    if (own) return { ...own, isPolitical: !own.isPlace, spelling };
  }
  return undefined;
}

function toMention(index: EntityIndex, entity: TopicEntity, spelling: string): CountryMention {
  return { codes: index.countriesOf(entity), isPlace: entity.kind === "place" || index.isCountry(entity), isPolitical: isPolitical(index, entity), spelling, ...(index.isCountry(entity) ? { isWhole: true as const } : {}) };
}

/** What the forms of a people's name have in common: "Deutscher", "deutschen" → "deutsch"; "Austrians" → "austrian". */
export function demonymStem(key: string, language: string): string {
  return language === "de" ? key.replace(/(?:innen|in|e[mnrs]?|n)$/, "") : key.replace(/s$/, "");
}

/** The key without a genitive s ("Israels"), if it has one to lose. */
export function withoutS(key: string): string | null {
  return key.endsWith("s") && key.length > getConfig().topics.places.minStem ? key.slice(0, -1) : null;
}

function isPolitical(index: EntityIndex, entity: TopicEntity): boolean {
  const { politicalRoots } = getConfig().topics.places;
  const seen = new Set<string>();
  for (let at: TopicEntity | undefined = entity; at && !seen.has(at.id); at = at.parent ? index.get(at.parent) : undefined) {
    if (politicalRoots.includes(at.id)) return true;
    seen.add(at.id);
  }
  return false;
}

function languagesOf(language: string | null): readonly string[] {
  return language === "en" ? ["en", "de"] : ["de", "en"];
}
