import { getConfig, type AppConfig } from "../config/Config.js";

/**
 * What a raw tag says, and whether it says anything (docs/TOPICS.md §3.1).
 * Pure functions; the word lists and patterns are config (`topics.text`).
 *
 * Everything that compares tags compares their **key**: plain letters, lower
 * case, nothing in between. `Künstliche Intelligenz`, `#KünstlicheIntelligenz`,
 * `kuenstliche-intelligenz` and Mastodon's own `kunstlicheintelligenz` (servers
 * hand hashtags out without their umlauts) come to the same or a derivable key.
 */

const ENTITIES: Record<string, string> = { amp: "&", quot: '"', apos: "'", nbsp: " ", lt: "<", gt: ">", shy: "" };

/** The tag as text: entities decoded (some publishers escape twice), no `#`, no soft hyphens. */
export function tagText(raw: string): string {
  let text = raw;
  for (let i = 0; i < 2 && text.includes("&"); i++) {
    text = text.replace(/&(?:#(\d+)|(\w+));/g, (m, code, name) =>
      code ? String.fromCodePoint(Math.min(0x10ffff, Number(code))) : (ENTITIES[name] ?? m),
    );
  }
  return text.replace(/­/g, "").replace(/\s+/g, " ").trim().replace(/^#+\s*/, "");
}

/** Letters and digits only, without diacritics, lower case: what two spellings of one tag share. */
export function foldKey(text: string): string {
  return text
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

/** The key with German `ae/oe/ue` written as Mastodon would write the umlaut (`koeln` → `koln`), or null. */
export function umlautKey(key: string): string | null {
  const out = key.replace(/([aou])e/g, "$1");
  return out === key ? null : out;
}

/**
 * The subject inside a publisher's wrapping: `Schwerpunkt Klimawandel`,
 * `Category: AI`, `topic:Regulation`, `Irankrieg 2026`, `Alternative für
 * Deutschland (AfD)`. A bracket is only dropped when one side abbreviates the
 * other — in `Frankfurt (Oder)` it is what tells two cities apart.
 */
export function unwrap(text: string): string {
  const { framing, trailingYear } = patterns();
  let out = text.replace(framing, "");
  const bracket = /^(.+?)\s*\(([^)]+)\)$/.exec(out);
  if (bracket && abbreviates(bracket[1]!, bracket[2]!)) out = bracket[1]!;
  out = out.replace(trailingYear, "").trim();
  return out || text;
}

function abbreviates(a: string, b: string): boolean {
  const short = a.length < b.length ? a : b;
  const long = short === a ? b : a;
  const capitals = (short.match(/\p{Lu}/gu) ?? []).length;
  return !/\s/.test(short) && capitals >= 2 && /\s/.test(long);
}

/**
 * A tag that can't be a topic, whoever uses it: a content-management code
 * (`pagetype:story`, `100312362`, `package-dmcy…==`), a date or time, a list of
 * places run together, or a word that names a rubric or format and no subject
 * (`topics.text.notTopics`: "news", "Kommentar", "Thursday").
 */
export function isJunk(text: string): boolean {
  const cfg = getConfig().topics.text;
  const p = patterns();
  const key = foldKey(text);
  return (
    key.length < cfg.minChars ||
    text.length > cfg.maxChars ||
    text.split(" ").length > cfg.maxWords ||
    !/\p{L}/u.test(text) ||
    // An id that spells a built-in object property would read that instead of a missing entry.
    key in Object.prototype ||
    p.code.test(text) ||
    p.notTopics.has(key) ||
    p.notTopics.has(foldKey(unwrap(text)))
  );
}

/**
 * Whether the tag is just the outlet talking about itself: `tagesschau.de` on
 * tagesschau.de, `wochentaz` on taz.de, `Heise Serien` on heise.de. The same
 * word is a perfectly good topic on another outlet's story.
 */
export function namesOutlet(key: string, outletDomain: string): boolean {
  const { minOutletName, secondLevelDomains } = getConfig().topics.text;
  const labels = outletDomain.toLowerCase().split(".");
  if (labels.length > 2 && secondLevelDomains.includes(labels[labels.length - 2]!)) labels.splice(-2, 1); // bbc.co.uk
  if (labels.length < 2) return false;
  const name = foldKey(labels[labels.length - 2]!);
  if (key === name || key === name + labels[labels.length - 1]!) return true;
  return name.length >= minOutletName && key.includes(name);
}

/** The key's possible singulars, longest first (`drohnen` → `drohne`, `drohn`), for `topics.text.endings` of the language. */
export function shorterForms(key: string, language: string | null): string[] {
  const { endings, minStem } = getConfig().topics.text;
  const out = new Set<string>();
  for (const l of language ? [language] : Object.keys(endings)) {
    for (const end of endings[l] ?? []) {
      if (key.endsWith(end) && key.length - end.length >= minStem) out.add(key.slice(0, -end.length));
    }
  }
  return [...out].sort((a, b) => b.length - a.length || (a < b ? -1 : 1));
}

interface Patterns {
  framing: RegExp;
  trailingYear: RegExp;
  code: RegExp;
  notTopics: Set<string>;
}
let source: AppConfig["topics"]["text"] | null = null;
let compiled: Patterns | null = null;

/** The config's patterns, compiled once per config object. */
function patterns(): Patterns {
  const cfg = getConfig().topics.text;
  if (cfg !== source || !compiled) {
    source = cfg;
    compiled = {
      framing: new RegExp(cfg.framingPattern, "i"),
      trailingYear: new RegExp(cfg.trailingYearPattern),
      code: new RegExp(cfg.codePattern, "i"),
      notTopics: new Set(cfg.notTopics.map(foldKey)),
    };
  }
  return compiled;
}
