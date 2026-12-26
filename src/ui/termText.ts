import { viewName } from "./viewNames.js";
import type { Said, Saying } from "../domain/terms.js";
import { format, formatDecimal, formatList, formatNumber, formatPercent, formatSpan, getStrings } from "../lang/Strings.js";
import { topicLabel } from "../topics/topicNames.js";

/** The words for what the ranking says about its numbers (`domain/terms`), whatever it is. */

/** The locale's words for a key; the key itself if there are none (a rule newer than its words). */
export function word(words: object, key: string): string {
  return (words as Record<string, string | undefined>)[key] ?? key;
}

/** `narrow`: "2,7 h", as on a small picture. */
export function said(value: Said, narrow = false): string {
  if (typeof value === "string") return value;
  if (typeof value === "number") return formatDecimal(value);
  if ("count" in value) return formatNumber(value.count);
  if ("points" in value) return formatDecimal(value.points, 1);
  if ("share" in value) return formatPercent(value.share);
  if ("span" in value) return formatSpan(value.span, narrow ? getStrings().ranking.readout.units : undefined);
  if ("sections" in value) return formatList(value.sections.map((id) => viewName(id)));
  return topicLabel(value.topic);
}

/** A text with everything a term says about itself filled in — or none, if it says too little for it. */
export function told(words: object, key: string, saying: Saying = {}): string {
  const text = (words as Record<string, string | undefined>)[key] ?? "";
  const full = format(text, Object.fromEntries(Object.entries(saying).map(([k, v]) => [k, said(v)])));
  return /\{\w+\}/.test(full) ? "" : full;
}
