import type { SectionId } from "../../domain/models.js";
import { SECTION_IDS } from "../../domain/models.js";
import { getConfig, type AppConfig } from "../../config/Config.js";

/**
 * Everything known about where a story belongs, most authoritative first. The
 * labels are raw, as the publisher wrote them.
 */
export interface SectionSignals {
  /** The article's address (after redirects). */
  url: string;
  /** JSON-LD `articleSection`. */
  ldSections?: readonly string[];
  /** The breadcrumb trail, root first, without home page and headline. */
  breadcrumb?: readonly string[];
  /** `article:section` and similar meta tags. */
  metaSections?: readonly string[];
  /** A configured section for this outlet's unlabelled stories (`pipeline.outlets.sections`). */
  outletSection?: SectionId;
  /** Whether the outlet is a regional one. */
  regional?: boolean;
  /** The item's raw tags (hashtags + page keywords). */
  tags?: readonly string[];
  title?: string;
}

/** What decided — for the debug tap and the tests. */
export type SectionSource = "ld" | "breadcrumb" | "meta" | "url" | "politics" | "mixed" | "keywords" | "outlet" | "regional" | "tags";

export interface SectionResult {
  section: SectionId;
  source: SectionSource;
}

/** The config's word lists, folded and indexed once per config object. */
interface Tables {
  /** folded label -> section */
  labels: Map<string, SectionId>;
  /** Labels that mean national *and* foreign politics. */
  politics: Set<string>;
  /** Labels of mixed bags such as "Panorama". */
  mixed: Set<string>;
  /** Places abroad / German states and cities, as labels. */
  foreign: Set<string>;
  regions: Set<string>;
  /** Words in tags and headlines that settle whether politics is domestic. */
  worldHints: Set<string>;
  germanyHints: Set<string>;
  tagHints: Map<string, SectionId>;
  foreignTlds: Set<string>;
}

let cachedSource: AppConfig["pipeline"]["sectionClassifier"] | null = null;
let cached: Tables | null = null;

function tables(): Tables {
  const src = getConfig().pipeline.sectionClassifier;
  if (src !== cachedSource || !cached) {
    const index = (lists: Partial<Record<SectionId, string[]>>): Map<string, SectionId> => {
      const map = new Map<string, SectionId>();
      for (const id of SECTION_IDS) for (const label of lists[id] ?? []) map.set(foldLabel(label), id);
      return map;
    };
    const set = (list: string[]): Set<string> => new Set(list.map(foldLabel));
    cachedSource = src;
    cached = {
      labels: index(src.aliases),
      politics: set(src.politicsLabels),
      mixed: set(src.mixedLabels),
      foreign: set(src.foreignPlaces),
      regions: set(src.germanRegions),
      worldHints: set([...src.foreignPlaces, ...src.worldHints]),
      germanyHints: set(src.germanyHints),
      tagHints: index(src.tagHints),
      foreignTlds: new Set(src.foreignTlds),
    };
  }
  return cached;
}

/**
 * Which front-page section a story belongs to, or null when nothing says so
 * clearly: a story missing from its section is found elsewhere on the page, one
 * in the wrong section looks broken. Pure; all vocabulary comes from
 * `pipeline.sectionClassifier`.
 *
 * The sources are asked in order of how directly the publisher states the
 * section — JSON-LD `articleSection`, breadcrumb, meta tags, the URL's path —
 * and the first one with a clear label wins. Within a source the *root-most*
 * known label decides ("Inland > Gesellschaft" is domestic news, "Wirtschaft >
 * Schweiz" economy). An `articleSection` that lists several sections is a bag of
 * tags rather than a hierarchy (watson.ch): the breadcrumb or URL is asked first,
 * and its first entry only counts if they say nothing.
 *
 * Two kinds of label are only noted while the search goes on for something
 * clearer:
 *
 *  - "Politik" says nothing about the country (`/politik/ausland/`, "Politik >
 *    Afrika" do). If nothing clearer turns up, tags and headline decide: places
 *    and people abroad only → `world`; German institutions only → `germany`;
 *    otherwise (none, or both) it stays open for whatever else was named beside
 *    it, or the outlet's default. For a regional outlet, politics that names a German place but no federal
 *    institution is `region`.
 *  - "Panorama", "Gesellschaft" hold whatever fits nowhere else: `culture`,
 *    unless the headline is about somewhere abroad (`world`); at a regional
 *    outlet simply `region`.
 *
 * And one label is doubted: outlets file the business side of anything under
 * "Wirtschaft" (`contestedSections`), a new film series included. If the story's
 * keywords name another section several times and economy never, that one it is.
 *
 * Domestic news of an outlet from another country (`derstandard.at/inland`) is
 * `world` here.
 */
export function classifySection(s: SectionSignals): SectionResult | null {
  const T = tables();
  const abroad = T.foreignTlds.has(tldOf(s.url));
  const placed = (section: SectionId): SectionId => (abroad && section === "germany" ? "world" : section);

  let politics = false;
  let mixed = false;
  // A section that was named, but not clearly enough to stop looking.
  let fallback: SectionResult | null = null;
  const sources: [SectionSource, readonly string[]][] = [
    ["ld", s.ldSections ?? []],
    ["breadcrumb", s.breadcrumb ?? []],
    ["meta", s.metaSections ?? []],
    ["url", pathLabels(s.url)],
  ];
  for (const [source, labels] of sources) {
    const found = readLabels(labels, T);
    politics ||= found.politics;
    mixed ||= found.mixed;
    const [section] = found.sections;
    if (!section) continue;
    const result = { section: placed(section), source };
    const isPlace = section === "germany" || section === "world" || section === "region";
    const tagBag = source === "ld" && found.sections.length > 1;
    if (!tagBag && (isPlace || !politics)) {
      const said = contestedBy(section, s, sources.flatMap(([, l]) => l), T);
      return said ? { section: placed(said), source: "keywords" } : result;
    }
    fallback ??= result;
  }

  if (politics) {
    if (abroad) return { section: "world", source: "politics" };
    const lean = politicsLean(s, T);
    if (lean) return { section: lean, source: "politics" };
  }
  if (fallback) return fallback;
  if (mixed && !politics) {
    if (s.regional) return { section: "region", source: "regional" };
    return { section: leanOf(phrases(s.title ?? ""), T) === "world" ? "world" : "culture", source: "mixed" };
  }
  if (s.outletSection) return { section: s.outletSection, source: "outlet" };
  // Politics that names both sides or neither stays open: single words of the
  // headline would only pick one, and at a regional outlet it may be national news.
  if (politics) return null;
  if (s.regional) return { section: "region", source: "regional" };

  const byTags = tagSection(s, T);
  return byTags ? { section: byTags, source: "tags" } : null;
}

/** What a source's labels name: the sections in order of appearance, and "Politik" / "Panorama" labels. */
function readLabels(
  labels: readonly string[],
  T: Tables,
): { sections: SectionId[]; politics: boolean; mixed: boolean } {
  const sections = new Set<SectionId>();
  let politics = false;
  let mixed = false;
  for (const label of labels) {
    // The whole label if it is known, else its parts ("Geld und Verbraucher").
    for (const part of [label, ...label.split(/\s*(?:[&/|+,]|\bund\b|\band\b)\s*/i)]) {
      const key = foldLabel(part);
      if (!key) continue;
      if (T.politics.has(key)) politics = true;
      else if (T.mixed.has(key)) mixed = true;
      else {
        const section = T.labels.get(key) ?? (T.foreign.has(key) ? "world" : T.regions.has(key) ? "region" : null);
        if (!section) continue;
        sections.add(section);
      }
      if (part === label) break;
    }
  }
  return { sections: [...sections], politics, mixed };
}

/** Domestic, foreign or — at a regional outlet — local politics, from tags and headline; null if unclear. */
function politicsLean(s: SectionSignals, T: Tables): "germany" | "world" | "region" | null {
  const words = [...(s.tags ?? []), s.title ?? ""].flatMap(phrases);
  const lean = leanOf(words, T);
  if (s.regional && lean === "germany" && !words.some((w) => T.germanyHints.has(w))) return "region";
  return lean;
}

/** Which country a set of words is about; null when they name both or neither. */
function leanOf(words: readonly string[], T: Tables): "germany" | "world" | null {
  const world = words.some((w) => T.worldHints.has(w));
  const germany = words.some((w) => T.germanyHints.has(w) || T.regions.has(w));
  return world === germany ? null : world ? "world" : "germany";
}

/** The section a story's keywords speak for against a doubtful label, or null: the label stands. */
function contestedBy(section: SectionId, s: SectionSignals, labels: readonly string[], T: Tables): SectionId | null {
  const { contestedSections, contestingKeywords } = getConfig().pipeline.sectionClassifier;
  if (!contestedSections.includes(section)) return null;
  const said = new Set(labels.map(foldLabel)); // the harvester puts the labels among the keywords
  const votes = new Map<SectionId, number>();
  for (const key of new Set((s.tags ?? []).map(foldLabel))) {
    const named = said.has(key) ? undefined : (T.labels.get(key) ?? T.tagHints.get(key));
    if (named) votes.set(named, (votes.get(named) ?? 0) + 1);
  }
  const ranked = [...votes].sort((a, b) => b[1] - a[1]);
  if (votes.has(section) || !ranked[0] || ranked[1]?.[1] === ranked[0][1]) return null;
  return ranked[0][1] >= contestingKeywords ? ranked[0][0] : null;
}

/**
 * A section from the item's tags and the words of its headline: the one most of
 * them point to, if no other gets as many. The weakest signal — asked last. The
 * name of a country says nothing beside German politics ("Dobrindt … USA").
 */
function tagSection(s: SectionSignals, T: Tables): SectionId | null {
  const votes = new Map<SectionId, number>();
  const words = new Set([...(s.tags ?? []).map(foldLabel), ...phrases(s.title ?? "")]);
  const domestic = [...words].some((w) => T.germanyHints.has(w));
  for (const key of words) {
    const section = T.tagHints.get(key) ?? (T.foreign.has(key) && !domestic ? "world" : null);
    if (section) votes.set(section, (votes.get(section) ?? 0) + 1);
  }
  const ranked = [...votes].sort((a, b) => b[1] - a[1]);
  if (!ranked[0] || ranked[1]?.[1] === ranked[0][1]) return null;
  return ranked[0][0];
}

/**
 * The directory names of an article URL, root first. The last segment is the
 * article itself unless it is the only one.
 */
export function pathLabels(url: string): string[] {
  let path: string;
  try {
    path = new URL(url).pathname;
  } catch {
    return [];
  }
  const segments = path.split("/").filter(Boolean).map(decode);
  return segments.slice(0, -1);
}

/**
 * One spelling per label: lower case, umlauts written out, everything else that
 * isn't a letter or digit a single hyphen — so "Köln", "koeln" and the path
 * segment `/koeln/` meet, as do "Science & Environment" and
 * `science-environment`.
 */
export function foldLabel(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/ä/g, "ae")
    .replace(/ö/g, "oe")
    .replace(/ü/g, "ue")
    .replace(/ß/g, "ss")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/&amp;/g, "&")
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-|-$/g, "");
}

/**
 * Every one- and two-word phrase of a text, folded ("Sachsen-Anhalt",
 * "Vereinigte Staaten"), and single words without a genitive s ("Israels").
 */
function phrases(text: string): string[] {
  const words = foldLabel(text).split("-").filter(Boolean);
  return words.flatMap((w, i) => [
    w,
    ...(w.length > 4 && w.endsWith("s") ? [w.slice(0, -1)] : []),
    ...(i + 1 < words.length ? [`${w}-${words[i + 1]}`] : []),
  ]);
}

function tldOf(url: string): string {
  try {
    return new URL(url).hostname.split(".").pop() ?? "";
  } catch {
    return "";
  }
}

function decode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}
