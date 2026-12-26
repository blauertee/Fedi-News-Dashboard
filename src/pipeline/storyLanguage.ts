import { detectLanguage, scoreLanguages } from "./languageDetector.js";
import type { NewsItem } from "../domain/models.js";
import { getConfig } from "../config/Config.js";

/**
 * Which language a story is in — the headline and teaser the user would read,
 * not the post that shared them. Asked in this order (measured on real stories,
 * docs/ARCHITECTURE.md "The language of a story"):
 *
 * 1. **What the article declares.** News pages do so reliably: JSON-LD, Open
 *    Graph, `<html lang>`, in the order given; before the page is read, what the
 *    user's server found there for the preview card. It holds unless the words are
 *    overwhelmingly in another language (`overruleLead`) — a template that says
 *    "en" over anything — and the headline doesn't agree with it either.
 * 2. **The words, the address, the post**, where nothing is declared. Each votes
 *    with a weight that says how often it was right (`weights`, in nats like the
 *    detector's own scores); the best must be ahead by `minLead`. The language set
 *    on a post is the weakest: whole outlets post German under "English".
 *
 * Else the answer is null: undetermined, never a guess. Pure.
 */
export interface LanguageSigns {
  /** What the user would read: headline, then teaser. */
  title: string;
  description: string;
  /** The article's address, after redirects. */
  url: string;
  /** What the page declares, most reliable first (`PageMetadata.languages`). */
  page?: readonly string[];
  /** The same as the user's server read it for the preview card. */
  card?: string | null;
  /** The language set on the post (for a boost: the original's). */
  status?: string | null;
  /** The text of the post. */
  post?: string;
}

export interface StoryLanguage {
  /** Lower-case primary subtag, or null: undetermined. */
  lang: string | null;
  /** The words by themselves leave no doubt about it either. */
  sure: boolean;
}

export function languageOfStory(signs: LanguageSigns): StoryLanguage {
  const { story, detector } = getConfig().pipeline.language;
  const text = scoreLanguages(`${signs.title}\n${signs.description}`);
  const claims = [...(signs.page ?? []), signs.card].map(languageCode).filter((c) => c !== null);
  if (text.script) {
    // Another script than Latin leaves only the choice among its languages.
    const named = [...claims, languageCode(signs.status)].find((c) => c !== null && text.script!.includes(c));
    return { lang: named ?? text.script[0]!, sure: true };
  }

  const notLatin = otherScripts();
  const [words, runnerUp] = ranked(text.scores);
  const lead = words[1] - runnerUp[1];
  const declared = claims.find((c) => !notLatin.has(c));
  if (declared) {
    // A language the detector has no words of can't be contradicted by them.
    const contradicted = text.scores.has(declared) && words[0] !== declared && lead >= story.overruleLead;
    const lang = contradicted && detectLanguage(signs.title).lang !== declared ? words[0] : declared;
    return { lang, sure: lang === words[0] && lead >= detector.certainLead };
  }

  const { weights } = story;
  const votes = new Map(text.scores);
  const vote = (lang: string | null, weight: number): void => {
    if (lang !== null && !notLatin.has(lang)) votes.set(lang, (votes.get(lang) ?? -weights.unknownWords) + weight);
  };
  vote(languageOfUrl(signs.url), weights.url);
  vote(languageCode(signs.status), weights.status);
  // Words the post adds to the headline are the sharer's, who may write in another language.
  if (signs.post && !signs.post.includes(signs.title)) vote(detectLanguage(signs.post).lang, weights.post);
  const [first, second] = ranked(votes);
  if (first[1] - second[1] < story.minLead) return { lang: null, sure: false };
  return { lang: first[0], sure: first[0] === words[0] && lead >= detector.certainLead };
}

/**
 * Whether a story is in none of the languages somebody chose (`app/StoryLanguageStore`;
 * null: any will do). One in no known language is.
 */
export function isOtherLanguage({ lang }: Pick<NewsItem, "lang">, allowed: ReadonlySet<string> | null): boolean {
  return allowed !== null && (lang === undefined || !allowed.has(lang));
}

/** The best two. */
function ranked(scores: ReadonlyMap<string, number>): [[string, number], [string, number]] {
  const [first, second] = [...scores].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  return [first!, second!];
}

/** Languages never written in Latin letters. */
function otherScripts(): Set<string> {
  const { scripts, alsoLatin } = getConfig().pipeline.language.detector;
  return new Set(Object.values(scripts).flat().filter((l) => !alsoLatin.includes(l)));
}

/** "de-AT", "de_DE", "DEU" -> "de"; null for what names no language. */
export function languageCode(tag: string | null | undefined): string | null {
  const primary = /^\s*([a-z]{2,3})(?![a-z])/i.exec(tag ?? "")?.[1]?.toLowerCase();
  if (!primary) return null;
  const { aliases, noLanguage } = getConfig().pipeline.language.story;
  return noLanguage.includes(primary) ? null : (aliases[primary] ?? primary);
}

/** The language an address names ("dw.com/de/…", "es.euronews.com"). */
export function languageOfUrl(url: string): string | null {
  const { urlPattern, urlLanguages } = getConfig().pipeline.language.story;
  const found = new RegExp(urlPattern, "i").exec(url)?.slice(1).find(Boolean)?.toLowerCase();
  return found !== undefined && urlLanguages.includes(found) ? found : null;
}
