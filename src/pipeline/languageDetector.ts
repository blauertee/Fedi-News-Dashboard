import { getConfig } from "../config/Config.js";
import type { LanguageConfig } from "../config/languageConfig.js";
import { atOnce, inSlices, type Steps } from "../util/breath.js";

/**
 * Which language a short text is in, from the text alone — a headline, a teaser,
 * a post. Pure and deterministic; no request, no library.
 *
 * Another script than Latin settles it by itself. Otherwise every word is
 * weighed (naive Bayes over `pipeline.language.detector.words`): a common word
 * speaks for the languages that have it — "der" for German alone, "in" for half of
 * Europe — and any other word for the languages whose spelling it resembles, much
 * more quietly, and a name hardly at all. The best language is the answer only if
 * it is ahead of the next by `minLead`: a headline made of names stays without
 * one, which is the point — whoever asks has other signs (`storyLanguage.ts`).
 */
export interface Detection {
  /** Lower-case primary subtag, or null: can't tell. */
  lang: string | null;
  /** Far enough ahead to be held against what others claim (`certainLead`). */
  certain: boolean;
  /** How much likelier it is than the next best language (nats); Infinity for another script. */
  lead: number;
}

export interface TextScores {
  /** How likely each language is, as nats behind the best (0). */
  scores: ReadonlyMap<string, number>;
  /** Written in another script than Latin: the languages that use it, the one meant first. */
  script?: readonly string[];
}

type Knobs = LanguageConfig["detector"];

export function detectLanguage(text: string, knobs: Knobs = getConfig().pipeline.language.detector): Detection {
  const { scores, script } = scoreLanguages(text, knobs);
  if (script) return { lang: script[0]!, certain: true, lead: Infinity };
  const [first, second] = [...scores].sort((a, b) => b[1] - a[1]);
  const lead = first && second ? first[1] - second[1] : 0;
  return { lang: lead >= knobs.minLead ? first![0] : null, certain: lead >= knobs.certainLead, lead };
}

export function scoreLanguages(text: string, knobs: Knobs = getConfig().pipeline.language.detector): TextScores {
  const model = modelOf(knobs);
  const read = readable(text.slice(0, knobs.maxChars).normalize("NFKC"), knobs);
  const script = scriptOf(read, model, knobs);
  if (script) return { scores: new Map(script.map((l) => [l, 0])), script };
  const scores = scoreWords(read, model, knobs);
  const best = Math.max(...scores);
  return { scores: new Map(model.languages.map((l, i) => [l, scores[i]! - best])) };
}

/** The text without addresses, mentions and hashtags, which are in no language — but if there is nothing else, the hashtags. */
function readable(text: string, knobs: Knobs): string {
  const cleaned = text.replace(/https?:\/\/\S+|\bwww\.\S+|@[\p{L}\p{N}_.@-]+/giu, " ");
  const words = cleaned.replace(/#[\p{L}\p{N}_-]+/gu, " ");
  return (words.match(/\p{L}/gu)?.length ?? 0) >= knobs.minLetters ? words : cleaned;
}
/** Words — but no lone capital consonant ("20 °C", "Studio B") unless an apostrophe ties it to one ("L'Italie"). */
const WORD = /(?!(?![AEIOUYÀÈÉ])\p{Lu}(?![\p{L}\p{M}'’]))[\p{L}\p{M}]+/gu;
/** Anything but Latin letters, accents and the usual punctuation. */
const OTHER_SCRIPT = /[^\0-ͯḀ-ỿ -⯿]/;

// ---- scripts -----------------------------------------------------------------------

function scriptOf(text: string, model: Model, knobs: Knobs): readonly string[] | null {
  if (!OTHER_SCRIPT.test(text)) return null;
  const enough = Math.max(knobs.minLetters, (text.match(/\p{L}/gu)?.length ?? 0) * knobs.scriptShare);
  let most = 0;
  let found: readonly string[] | null = null;
  for (const { pattern, languages } of model.scripts) {
    const count = text.match(pattern)?.length ?? 0;
    if (count < enough || count <= most) continue;
    most = count;
    found = languages;
  }
  // Letters only one of them has: kana among Chinese characters, the Ukrainian "ї".
  const own = found?.find((l) => model.scriptLetters.get(l)?.test(text));
  return own ? [own, ...found!.filter((l) => l !== own)] : found;
}

// ---- words -------------------------------------------------------------------------

function scoreWords(text: string, model: Model, knobs: Knobs): Float64Array {
  const n = model.languages.length;
  const scores = Float64Array.from(model.languages, (l) => -(knobs.prior[l] ?? 0));
  const foreign = Math.log(knobs.foreignWord);
  let first = true;
  for (const [word] of text.matchAll(WORD)) {
    const lower = word.toLowerCase();
    const listed = model.listed.get(lower);
    if (listed) {
      for (let l = 0; l < n; l++) scores[l]! += listed[l]! || foreign;
    } else if (lower.length >= GRAM) {
      const isName = !first && word !== lower && word.length <= knobs.nameMaxChars;
      const spelled = spelling(lower, model, knobs);
      const top = Math.max(...spelled);
      const weight = isName ? knobs.nameWeight : knobs.spellingWeight;
      for (let l = 0; l < n; l++) scores[l]! -= Math.min(knobs.spellingMax, weight * (top - spelled[l]!));
    }
    first = false;
  }
  return scores;
}

/** The log-likelihood of a word's letters in each language, each letter after the two before it. */
function spelling(word: string, model: Model, knobs: Knobs): Float64Array {
  const known = model.spelled.get(word);
  if (known) return known;
  const { smoothing, backoff } = knobs;
  const out = new Float64Array(model.languages.length);
  const text = `^${word}$`;
  for (let i = 1; i < text.length; i++) {
    const [one, two, before, three, beforeThat] = [text[i]!, text.slice(i - 1, i + 1), text[i - 1]!, text.slice(i - 2, i + 1), text.slice(i - 2, i)]
      .map((gram) => model.grams.get(gram));
    for (let l = 0; l < out.length; l++) {
      const letter = ((one?.[l] ?? 0) + smoothing) / (model.letters[l]! + smoothing * ALPHABET);
      const pair = ((two?.[l] ?? 0) + backoff * letter) / ((before?.[l] ?? 0) + backoff);
      const triple = i > 1 ? ((three?.[l] ?? 0) + backoff * pair) / ((beforeThat?.[l] ?? 0) + backoff) : pair;
      out[l]! += Math.log(triple);
    }
  }
  if (model.spelled.size >= MAX_SPELLED) model.spelled.clear();
  model.spelled.set(word, out);
  return out;
}

/** Letters in a row the spelling is judged by. */
const GRAM = 3;
/** Roughly how many letters a Latin alphabet has with its accents: what smoothing spreads over. */
const ALPHABET = 60;
/** Words remembered: the news of a day repeat a few thousand. */
const MAX_SPELLED = 5000;

// ---- the model ---------------------------------------------------------------------

interface Model {
  languages: string[];
  /** Word -> its log chance per language; 0 where it isn't listed. */
  listed: Map<string, Float64Array>;
  /** One to three letters in a row -> how often per language, counted over the lists. */
  grams: Map<string, Float64Array>;
  letters: Float64Array;
  spelled: Map<string, Float64Array>;
  scripts: { pattern: RegExp; languages: readonly string[] }[];
  scriptLetters: Map<string, RegExp>;
}

/** The word lists taken apart, once per config. */
const models = new WeakMap<Knobs, Model>();

function modelOf(knobs: Knobs): Model {
  return models.get(knobs) ?? atOnce(building(knobs));
}

/** Take the word lists apart ahead of time, without keeping a slow computer busy for long at a stretch. */
export async function prepareDetector(): Promise<void> {
  const { detector, sliceMs } = getConfig().pipeline.language;
  if (!models.has(detector)) await inSlices(building(detector), sliceMs);
}

function* building(knobs: Knobs): Steps<Model> {
  const languages = Object.keys(knobs.words);
  const model: Model = {
    languages,
    listed: new Map(),
    grams: new Map(),
    letters: new Float64Array(languages.length),
    spelled: new Map(),
    scripts: Object.entries(knobs.scripts).map(([script, ls]) => ({ pattern: new RegExp(`[${script.split("|").map((s) => `\\p{Script=${s}}`).join("")}]`, "gu"), languages: ls })),
    scriptLetters: new Map(Object.entries(knobs.scriptLetters).map(([l, p]) => [l, new RegExp(p, "iu")])),
  };
  const row = (map: Map<string, Float64Array>, key: string): Float64Array => {
    const found = map.get(key) ?? new Float64Array(languages.length);
    map.set(key, found);
    return found;
  };
  for (const [l, language] of languages.entries()) {
    const words = [...new Set(knobs.words[language]!.normalize("NFKC").split(/\s+/))];
    for (const [place, word] of words.entries()) {
      yield;
      row(model.listed, word)[l] = Math.log(knobs.listedShare / (place + knobs.listedOffset));
      const text = `^${word}$`;
      for (let i = 0; i < text.length; i++) {
        if (i > 0) model.letters[l]! += 1;
        for (let size = 1; size <= GRAM && i + size <= text.length; size++) row(model.grams, text.slice(i, i + size))[l]! += 1;
      }
    }
  }
  models.set(knobs, model);
  return model;
}
