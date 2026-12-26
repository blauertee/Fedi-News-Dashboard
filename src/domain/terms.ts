import type { SectionId } from "./models.js";

/**
 * How the ranking says what its numbers are made of: lists of named terms and checks. The
 * number that counts *is* the `total` of its terms, so that "Explain the ranking" (explain/) can
 * show whatever a rule consists of without knowing the rule. To change one, change the list
 * its function returns; the words for a new `key` go into `ranking.terms` / `ranking.how`
 * (`ranking.checks`, `ranking.remarks`) of the locale files. docs/SCORING.md §8.
 */

/** Something a text about a term can name; numbers and names are written by the locale's rules. */
export type Said =
  | string
  /** Two decimals. */
  | number
  | { count: number }
  /** One decimal: likes and boosts brought back from their logarithm. */
  | { points: number }
  /** 0…1 as a percentage. */
  | { share: number }
  /** A length of time, in ms. */
  | { span: number }
  | { sections: readonly SectionId[] }
  | { topic: string };

export type Saying = Record<string, Said>;

export interface Term {
  key: string;
  /**
   * What it does to the result so far: `start` it, `add` to it, multiply it (`times`), keep it
   * from being higher (`atMost`). `info`: a figure the others rest on; it enters nothing itself.
   */
  op: "start" | "add" | "times" | "atMost" | "info";
  value: number;
  /** How the value is written, if not as a plain number. */
  shown?: Said;
  /** For the text on how it comes about (`ranking.how.<key>`). */
  with?: Saying;
}

/** A number and what it is made of. */
export interface Breakdown {
  terms: readonly Term[];
  /** `total(terms)`. */
  value: number;
}

/** A condition, and whether it is met. */
export interface Check {
  key: string;
  ok: boolean;
  with?: Saying;
}

/** Something to know about a number, in a sentence (`ranking.remarks.<key>`). */
export interface Remark {
  key: string;
  with?: Saying;
}

/** Work a list of terms out, from the first to the last. */
export function total(terms: readonly Term[]): number {
  let result = 0;
  for (const { op, value } of terms) {
    if (op === "start") result = value;
    else if (op === "add") result += value;
    else if (op === "times") result *= value;
    else if (op === "atMost") result = Math.min(result, value);
  }
  return result;
}

export function breakdown(terms: readonly Term[]): Breakdown {
  return { terms, value: total(terms) };
}
