import type { SectionId } from "../../domain/models.js";
import { SECTION_IDS } from "../../domain/models.js";
import { getConfig, type AppConfig } from "../../config/Config.js";
import { EntityIndex, type TopicEntity } from "../../topics/EntityIndex.js";
import { countriesIn, countryOfLabel, EVERYWHERE } from "../../topics/placeNames.js";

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
  /** The item's raw tags (hashtags + page keywords). */
  tags?: readonly string[];
  title?: string;
  /** The language of the headline, if known. */
  language?: string | null;
}

/** What decided — for the debug tap and the tests. */
export type SectionSource = "ld" | "breadcrumb" | "meta" | "url" | "politics" | "news" | "mixed" | "keywords" | "outlet" | "tags";

export interface SectionResult {
  /** Null: only the country is known. */
  section: SectionId | null;
  /** The country the story is about, if `section` rests on it: ISO 3166 codes joined by `+`. Whose home that is, `placedSection` asks. */
  country?: string;
  source: SectionSource;
}

/** The config's word lists, folded and indexed once per config object. */
interface Tables {
  /** folded label -> section */
  labels: Map<string, SectionId>;
  /** Labels that mean national *and* foreign politics. */
  politics: Set<string>;
  /** Labels of crime, courts, accidents, weather: news, wherever it happened. */
  news: Set<string>;
  /** Labels of mixed bags such as "Panorama". */
  mixed: Set<string>;
  /** Labels of an outlet's own area ("Lokales"). They name no section. */
  local: Set<string>;
  /** Words for a country's own institutions, whichever country it is. */
  institutions: Set<string>;
  tagHints: Map<string, SectionId>;
  genericTlds: Set<string>;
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
      news: set(src.newsLabels),
      mixed: set(src.mixedLabels),
      local: set(src.localLabels),
      institutions: set(src.institutions),
      tagHints: index(src.tagHints),
      genericTlds: new Set(src.genericTlds),
    };
  }
  return cached;
}

const NO_PLACES = EntityIndex.parse("");
/** A keyword that is a website: whose story it is, not what it is about. */
const HOST = /^(?:[\p{L}\p{N}-]+\.)+\p{L}{2,}$/u;

/**
 * Which front-page section a story belongs to, or null when nothing says so
 * clearly: a story missing from its section is found elsewhere on the page, one
 * in the wrong section looks broken. Pure; the vocabulary comes from
 * `pipeline.sectionClassifier`, what is known of places, people and institutions from the
 * topic dictionary (`places`, docs/TOPICS.md §11).
 *
 * It doesn't know where the user is at home: `national` means a country's own affairs, and
 * `country` says whose. An Austrian outlet's "Inland" is `national`, AT — at home for one
 * user, abroad for another (`placedSection`).
 *
 * The sources are asked in order of how directly the publisher states the
 * section — JSON-LD `articleSection`, breadcrumb, meta tags, the URL's path —
 * and the first one with a clear label wins. Within a source the *root-most*
 * known label decides ("Inland > Gesellschaft" is domestic news, "Wirtschaft >
 * Schweiz" economy). An `articleSection` that lists several sections is a bag of
 * tags rather than a hierarchy (watson.ch): the breadcrumb or URL is asked first,
 * and its first entry only counts if they say nothing.
 *
 * Three kinds of label are only noted while the search goes on for something
 * clearer:
 *
 *  - "Politik" says nothing about the country (`/politik/ausland/`, "Politik >
 *    Afrika" do). If nothing clearer turns up, whom and what tags and headline name decides
 *    (`leanOf`); if that is several countries or none, it stays open for whatever else was named
 *    beside it, or the outlet's default.
 *  - "Kriminalität", "Justiz", "Blaulicht", "Wetter" are news, not culture: of the country they
 *    happened in, by the places named, else the outlet's own.
 *  - "Panorama", "Gesellschaft" hold whatever fits nowhere else. The story's own words decide: they
 *    speak of culture or everyday life; or they name a place; or it has no section.
 *
 * And one label is doubted: outlets file the business side of anything under
 * "Wirtschaft" (`contestedSections`), a new film series included. If the story's
 * keywords name another section several times and economy never, that one it is.
 */
export function classifySection(s: SectionSignals, places: EntityIndex = NO_PLACES): SectionResult | null {
  const T = tables();
  const home = countryOfOutlet(s.url, T);
  const about = (country: string | null, source: SectionSource): SectionResult =>
    country === EVERYWHERE ? { section: "world", source } : { section: "national", ...(country ? { country } : {}), source };

  let politics = false;
  let news = false;
  let mixed = false;
  // "Lokales": at home for the outlet, however far away what the headline names.
  let local = false;
  // A section that was named, but not clearly enough to stop looking.
  let fallback: SectionResult | null = null;
  const sources: [SectionSource, readonly string[]][] = [
    ["ld", s.ldSections ?? []],
    ["breadcrumb", s.breadcrumb ?? []],
    ["meta", s.metaSections ?? []],
    ["url", pathLabels(s.url)],
  ];
  for (const [source, labels] of sources) {
    const found = readLabels(labels, s.language ?? null, places, T);
    politics ||= found.politics;
    news ||= found.news;
    mixed ||= found.mixed;
    local ||= labels.some((l) => T.local.has(foldLabel(l)));
    const [named] = found.sections;
    if (!named) continue;
    const { section } = named;
    const result: SectionResult =
      section === "national" ? about(named.country ?? home, source) : section === "world" ? { ...worldly(s, home, places, T), source } : { section, source };
    const isPlace = section === "national" || section === "world";
    const tagBag = source === "ld" && found.sections.length > 1;
    if (!tagBag && (isPlace || !(politics || news))) {
      const said = contestedBy(section, s, sources.flatMap(([, l]) => l), T);
      return said ? { section: said, source: "keywords" } : result;
    }
    fallback ??= result;
  }

  if (politics) {
    const lean = leanOf(s, home, places, T, "anything");
    if (lean !== null) return about(lean, "politics");
  }
  if (news) return about(leanOf(s, home, places, T, "places") ?? home, "news");
  if (fallback) return fallback;
  if (mixed && !politics) {
    // The keywords say it as plainly as a rubric would: "Panorama", tagged "Wetter".
    if ((s.tags ?? []).some((t) => T.news.has(foldLabel(t)))) return about(leanOf(s, home, places, T, "places") ?? home, "news");
    if (isEveryday(s, sources.flatMap(([, l]) => l), places, T)) return { section: "culture", source: "mixed" };
    const lean = local ? null : leanOf(s, home, places, T, "places");
    if (lean) return about(lean, "mixed");
  }
  if (s.outletSection) return { section: s.outletSection, source: "outlet" };
  // Politics that names both sides or neither stays open: single words of the
  // headline would only pick one. That it isn't about home is said all the same.
  if (politics) return home ? { section: null, country: home, source: "politics" } : null;
  return tagSection(s, home, places, T, local, about);
}

/**
 * Where a story stands for somebody at home in `home` (an ISO 3166 code): a country's own affairs
 * under `national` if it is theirs, else under `world`.
 */
export function placedSection(filed: { section?: SectionId; country?: string }, home: string | null): SectionId | undefined {
  const { section, country } = filed;
  const isHome = country !== undefined && home !== null && country.split("+").includes(home);
  if (section === "national") return country === undefined || home === null || isHome ? "national" : "world";
  if (section === "world") return isHome ? "national" : "world";
  // Politics nobody could place, of an outlet from abroad.
  return section ?? (country !== undefined && home !== null && !isHome ? "world" : undefined);
}

/** What a source's labels name: the sections in order of appearance, and the labels that only narrow it down. */
function readLabels(
  labels: readonly string[],
  language: string | null,
  places: EntityIndex,
  T: Tables,
): { sections: { section: SectionId; country?: string }[]; politics: boolean; news: boolean; mixed: boolean } {
  const sections = new Map<string, { section: SectionId; country?: string }>();
  let politics = false;
  let news = false;
  let mixed = false;
  for (const label of labels) {
    // The whole label if it is known, else its parts ("Geld und Verbraucher").
    for (const part of [label, ...label.split(/\s*(?:[&/|+,]|\bund\b|\band\b)\s*/i)]) {
      const key = foldLabel(part);
      if (!key) continue;
      if (T.politics.has(key)) politics = true;
      else if (T.news.has(key)) news = true;
      else if (T.mixed.has(key)) mixed = true;
      else {
        const section = T.labels.get(key);
        const country = section ? null : countryOfLabel(places, part.replace(/[-_]+/g, " "), language);
        if (section) sections.set(section, { section });
        else if (country) sections.set(country.join("+"), country.includes(EVERYWHERE) ? { section: "world" } : { section: "national", country: country.join("+") });
        else continue;
      }
      if (part === label) break;
    }
  }
  return { sections: [...sections.values()], politics, news, mixed };
}

/** News from abroad, as its outlet calls it. If that outlet is from elsewhere, "abroad" may be the user's home: the country is noted. */
function worldly(s: SectionSignals, home: string | null, places: EntityIndex, T: Tables): Pick<SectionResult, "section" | "country"> {
  const codes = home === null ? [] : namedCountries(s, places, T, "places").filter((c) => !c.includes(home));
  return codes.length === 1 && codes[0] !== EVERYWHERE ? { section: "world", country: codes[0]! } : { section: "world" };
}

/**
 * What may tell the country: whatever belongs to one; places and politics; the same without mere
 * adjectives ("a Chinese mission" may be about space); places alone.
 */
type By = "anything" | "politics" | "names" | "places";

/** The countries tags and headline name, each once (`+` joins those one name belongs to). */
function namedCountries(s: SectionSignals, places: EntityIndex, T: Tables, by: By): string[] {
  const language = s.language ?? null;
  const mentions = [...countriesIn(places, s.title ?? "", language), ...(s.tags ?? []).flatMap((t) => countriesIn(places, capital(t), language))];
  return [...new Set(mentions.filter((m) => !T.institutions.has(foldLabel(m.spelling)) && (m.isPlace ? !(by === "names" && m.isAdjective) : by === "anything" || (by !== "places" && m.isPolitical))).map((m) => m.codes.join("+")))];
}

const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * The one country a story is about by what tags and headline name — `*` for abroad in
 * general, `""` for the outlet's own if that isn't known —, or null: none, or home *and* another
 * ("Merz trifft Trump"). Words for a country's
 * institutions ("Bundesrat", "Koalition") mean those of the outlet's country.
 */
function leanOf(s: SectionSignals, home: string | null, places: EntityIndex, T: Tables, by: By): string | null {
  const codes = namedCountries(s, places, T, by);
  const placesOnly = by === "places";
  const own = [...(s.tags ?? []), s.title ?? ""].flatMap(phrases).some((w) => T.institutions.has(w));
  if (codes.length === 0) return own && !placesOnly ? (home ?? "") : null;
  const isHome = (c: string): boolean => home !== null && c.split("+").includes(home);
  if (own && !placesOnly && !codes.every(isHome)) {
    // The own government is named, and somebody else's country: both sides, unless the outlet's country isn't known and only one is.
    return home === null && codes.length === 1 && codes[0] !== EVERYWHERE ? codes[0]! : null;
  }
  if (codes.length === 1) return codes[0]!;
  if (codes.every(isHome)) return home;
  if (codes.some(isHome)) return null;
  // Several others: abroad for everybody, unless one of them is the user's home. Where the outlet is at home isn't known without its address.
  return home === null ? null : EVERYWHERE;
}

/** Whether tags and headline of a story from a mixed bag speak of culture or everyday life, and not of crime, disaster or war. */
function isEveryday(given: SectionSignals, labels: readonly string[], places: EntityIndex, T: Tables): boolean {
  const { everydayRoots, graveRoots } = getConfig().pipeline.sectionClassifier;
  // The harvester puts the labels among the keywords; "Gesellschaft" alone says nothing. Nor does an outlet's address: "tagesschau.de" is no programme here.
  const said = new Set(labels.map(foldLabel));
  const s = { ...given, tags: (given.tags ?? []).filter((t) => !said.has(foldLabel(t)) && !HOST.test(t)) };
  const roots = new Set(topicsOf(s, places).flatMap((e) => rootsOf(places, e)));
  if (graveRoots.some((r) => roots.has(r))) return false;
  if (everydayRoots.some((r) => roots.has(r))) return true;
  const words = [...(s.tags ?? []).map(foldLabel), ...phrases(s.title ?? "")];
  return words.some((w) => T.tagHints.get(w) === "culture" || (T.labels.get(w) === "culture" && !T.mixed.has(w)));
}

/** The dictionary's concepts among the tags. */
function topicsOf(s: SectionSignals, places: EntityIndex): TopicEntity[] {
  return (s.tags ?? []).flatMap((t) => places.find(t, s.language ?? null) ?? []);
}

/** A concept and everything it is filed under. */
function rootsOf(places: EntityIndex, entity: TopicEntity): string[] {
  const chain: string[] = [];
  for (let at: TopicEntity | undefined = entity; at && !chain.includes(at.id); at = at.parent ? places.get(at.parent) : undefined) chain.push(at.id);
  return chain;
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
 * them point to, if no other gets as many. The weakest signal — asked last.
 */
function tagSection(
  s: SectionSignals,
  home: string | null,
  places: EntityIndex,
  T: Tables,
  local: boolean,
  about: (country: string | null, source: SectionSource) => SectionResult,
): SectionResult | null {
  const votes = new Map<SectionId, number>();
  const words = new Set([...(s.tags ?? []).map(foldLabel), ...phrases(s.title ?? "")]);
  for (const key of words) {
    const section = T.tagHints.get(key);
    if (section) votes.set(section, (votes.get(section) ?? 0) + 1);
  }
  const ranked = [...votes].sort((a, b) => b[1] - a[1]);
  const lean = local ? null : leanOf(s, home, places, T, "politics");
  if (!ranked[0]) return lean !== null ? about(lean, "tags") : null;
  if (ranked[1]?.[1] === ranked[0][1]) return null;
  // One word among a dozen and a half says little: some outlets tag whatever a story touches on.
  if (ranked[0][1] === 1 && (s.tags ?? []).length > getConfig().pipeline.sectionClassifier.loneHintMaxTags) return null;
  // A town at home says nothing beside the subject; a place abroad or home politics is as good a sign as one word.
  const isAside = leanOf(s, home, places, T, "names") === null || (lean === home && leanOf(s, home, places, T, "places") === lean);
  return isAside || ranked[0][1] > 1 ? { section: ranked[0][0], source: "tags" } : null;
}

/**
 * The country an outlet's address ends on, as an ISO 3166 code, or null: `.com` says
 * nothing, nor does a country's domain that everybody uses (`genericTlds`: `.tv`, `.io`).
 */
export function countryOfOutlet(url: string, T: Tables = tables()): string | null {
  const tld = tldOf(url);
  if (tld.length !== 2 || T.genericTlds.has(tld)) return null;
  return getConfig().pipeline.sectionClassifier.tldCountries[tld] ?? tld.toUpperCase();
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
