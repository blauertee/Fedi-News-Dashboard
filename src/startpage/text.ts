/**
 * Tidying short texts a person types (or a file or a web service supplies)
 * before they are stored and shown: names, labels. Pure.
 */

/** Control, zero-width and text-direction characters: invisible, and able to disguise what a label says. */
const INVISIBLE = /[\u0000-\u001f\u007f-\u009f\u200b\u200e\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g;

/** One line, no invisible characters, single spaces, at most `max` characters as a reader counts them. */
export function tidyText(raw: string, max: number): string {
  const text = raw.replace(/[\t\n\r]+/g, " ").replace(INVISIBLE, "").replace(/\s+/g, " ").trim();
  return graphemes(text).slice(0, max).join("").trim();
}

/** Whether `v` is a non-empty string `tidyText` would leave exactly as it is. */
export function isTidyText(v: unknown, max: number): v is string {
  return typeof v === "string" && v !== "" && tidyText(v, max) === v;
}

/** The characters as a reader counts them: an emoji made of several code points is one. */
export function graphemes(text: string): string[] {
  return [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)].map((s) => s.segment);
}
