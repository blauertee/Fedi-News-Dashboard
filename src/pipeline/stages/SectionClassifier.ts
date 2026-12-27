import { RUBRIC_IDS, type NewsItem, type PageClaim, type RubricId, type SectionId } from "../../domain/models.js";
import { TOPIC_ROOTS, wholeOf, type TopicId, type TopicRoot } from "../../domain/taxonomy.js";
import { getConfig, type AppConfig } from "../../config/Config.js";
import { EntityIndex, type TopicKind } from "../../topics/EntityIndex.js";
import { countriesIn, countryOfLabel, EVERYWHERE } from "../../topics/placeNames.js";
import { namesNews, spotTopics } from "../../topics/TopicSpotter.js";
import { languageOfCountry } from "../../lang/countries.js";
import { isCarrier, noNewsKind } from "../../sources/sourceKind.js";
import { hostMatches } from "../../util/url.js";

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
  /** The item's raw tags (hashtags + page keywords). */
  tags?: readonly string[];
  title?: string;
  /** Asked only for the country, where headline and tags name none: a teaser mentions too much to say what a story is about. */
  teaser?: string;
  /** The language of the headline, if known. */
  language?: string | null;
  /** What the story is about (`NewsItem.topics`). */
  topics?: readonly TopicId[];
  /** What its page declared itself to be: one that is a dated article is on its outlet's own site (`countryOfOutlet`). */
  claim?: PageClaim;
}

/** What decided — for the debug tap and the tests. */
export type SectionSource = "ld" | "breadcrumb" | "meta" | "url" | "politics" | "news" | "mixed" | "keywords" | "tags" | "topics" | "words" | "local";

export interface SectionResult {
  /** Null: only the country is known. */
  section: SectionId | null;
  /** The country the story is about, if `section` rests on it: ISO 3166 codes joined by `+`. Whose home that is, `placedSection` asks. */
  country?: string;
  /** Instead, where nobody can tell the country: the language of the story. */
  language?: string;
  source: SectionSource;
}

/** The same before the topics had a say: what the publisher calls it. */
interface RubricResult extends Omit<SectionResult, "section"> {
  section: RubricId | null;
}

/** The config's word lists, folded and indexed once per config object. */
interface Tables {
  /** folded label -> rubric */
  labels: Map<string, RubricId>;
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
  tagHints: Map<string, RubricId>;
  genericTlds: Set<string>;
}

let cachedSource: AppConfig["pipeline"]["sectionClassifier"] | null = null;
let cached: Tables | null = null;

function tables(): Tables {
  const src = getConfig().pipeline.sectionClassifier;
  if (src !== cachedSource || !cached) {
    const index = (lists: Partial<Record<RubricId, string[]>>): Map<string, RubricId> => {
      const map = new Map<string, RubricId>();
      for (const id of RUBRIC_IDS) for (const label of lists[id] ?? []) map.set(foldLabel(label), id);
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
 *    beside it, and for what the story is about; in the end `openPolitics` decides.
 *  - "Kriminalität", "Justiz", "Blaulicht", "Wetter" are news, not culture: of the country they
 *    happened in, by the places named, else `whoseNews`.
 *  - "Panorama", "Gesellschaft" hold whatever fits nowhere else. What the story is about decides, unless
 *    that is a crime or a war, too; else the place it names; else it has no section.
 *
 * And one label is doubted: outlets file the business side of anything under
 * "Wirtschaft" (`contestedSections`), a new film series included. If the story's
 * keywords name another section several times and economy never, that one it is.
 *
 * A rubric is broader than a section: "Wissen" may be technology or health. Which it is the story's
 * topics say (`sectionOfRubric`); a story its publisher calls nothing they may place by themselves
 * (`sectionByTopics`), which is for the caller to ask, as other things go before that.
 */
export function classifySection(s: SectionSignals, places: EntityIndex = NO_PLACES): SectionResult | null {
  const T = tables();
  const found = classifyRubric(s, places, T);
  if (found?.source === "mixed" || (found === null && isMixedBag(s, T))) {
    const votes = votesOf(s, places);
    const root = leading(votes);
    if (root && !votes.sides.some((v) => v.root.byCountry)) return { section: root.id, source: "topics" };
  }
  return found?.section ? { ...found, section: sectionOfRubric(found.section, s, places) } : found;
}

/**
 * The section a story of this rubric belongs to: the root most of its topics lie under, among those the rubric covers, or the rubric as
 * a whole. That it is one of these its publisher has said, so a single topic will do here.
 */
export function sectionOfRubric(rubric: RubricId, s: SectionSignals, places: EntityIndex = NO_PLACES): SectionId {
  if (rubric === "national" || rubric === "world") return rubric;
  return votesOf(s, places).sides.find((v) => v.root.rubric === rubric)?.root.id ?? wholeOf(rubric);
}

/**
 * The section what a story is about leads to, for one its publisher files under none: the root its topics agree
 * on (`leading`). Politics, crime, war and disasters are looked for under the country they are
 * about (`TopicRoot.byCountry`): those the headline names, else those the tags name, else `whoseNews` it is.
 */
export function sectionByTopics(s: SectionSignals, places: EntityIndex = NO_PLACES): SectionResult | null {
  const root = leading(votesOf(s, places));
  if (root && !root.byCountry) return { section: root.id, source: "topics" };
  if (!root && !isNewsByWords(s, places)) return null;
  const T = tables(), source = root ? "topics" : "words";
  const country = countriesNamed({ ...s, tags: [] }, places, T) ?? countriesNamed({ ...s, title: "" }, places, T);
  return country === null ? whoseNews(s, places, T, source) : about(root && !root.isEvent ? alsoAtHome(country, s, places) : country, source);
}

/**
 * The countries a headline names, and the outlet's own if the teaser says it happened in a place there: "Nurse deported to Iraq" — "in
 * Schleswig-Holstein" — is home news, not only the world's. The country's name alone doesn't say that: most news from abroad come back to it.
 */
function alsoAtHome(country: string, s: SectionSignals, places: EntityIndex): string {
  const home = countryOfOutlet(s.url, s);
  if (home === null || country.split("+").includes(home)) return country;
  const isThere = countriesIn(places, s.teaser ?? "", s.language ?? null).some((m) => m.isPlace && !m.isAdjective && !m.isWhole && m.codes.includes(home));
  return isThere ? joined([country, home]) : country;
}

/**
 * News of nobody knows where: of the countries the teaser names, else of the outlet's own, else of wherever people
 * speak its language — `npr.org` is news from abroad to a reader in Germany, `netzpolitik.org` is not. Null: no telling.
 */
function whoseNews(s: SectionSignals, places: EntityIndex, T: Tables, source: SectionSource): RubricResult | null {
  const told = namedCountries({ ...s, title: s.teaser ?? "", tags: [] }, places, T, "names");
  return told.length > 0 ? about(joined(told), source) : ownNews(s, T, source);
}

/** News of the outlet's own country. */
function ownNews(s: SectionSignals, T: Tables, source: SectionSource): RubricResult | null {
  const home = countryOfOutlet(s.url, s);
  if (home) return about(home, source);
  return s.language ? { section: "national", language: s.language, source } : null;
}

/**
 * A story its publisher calls "Politik", when neither that nor its topics lead anywhere: of the countries it names,
 * for whoever lives in one of them; naming none, `whoseNews` it is.
 */
export function openPolitics(s: SectionSignals, places: EntityIndex = NO_PLACES): SectionResult | null {
  const T = tables();
  const named = countriesNamed(s, places, T);
  return named === null ? whoseNews(s, places, T, "politics") : about(named, "politics");
}

/**
 * The last thing to ask of a story nothing else places: a headline that names places of two countries or more is
 * about what is between them ("Poland welcomes Germany's new rules at the border"), so it is home news in each and the
 * world's elsewhere. Not if it names a subject, too, also as the beginning of a word ("Handballerinnen"), or nothing else: that is
 * a match ("Semi-final: Hungary – Germany"). A single country says too little: "From Ulm to California" is about neither.
 */
export function sectionBetween(s: SectionSignals, places: EntityIndex = NO_PLACES): SectionResult | null {
  const T = tables();
  const title = s.title ?? "";
  const mentions = countriesIn(places, title, s.language ?? null).filter((m) => m.isPlace && !m.codes.includes(EVERYWHERE));
  const codes = [...new Set(mentions.map((m) => m.codes.join("+")))];
  const { subjectStemChars } = getConfig().pipeline.sectionClassifier;
  const stems = [...T.tagHints.keys()].filter((hint) => hint.length >= subjectStemChars);
  if (codes.length < 2 || phrases(title).some((word) => stems.some((stem) => word.startsWith(stem)))) return null;
  const others = mentions.reduce((text, m) => text.replaceAll(m.spelling, ""), title.replace(/^[^:]*:\s/, ""));
  return /\p{L}/u.test(others) ? about(joined(codes), "tags") : null;
}

/**
 * What is left of a story when nothing says what it is about, but its publisher has it under "Lokales" or "Region": news of the
 * outlet's own country, from some town in it. (Is that the user's own region, it stands there: `region/regionMatcher`.)
 */
export function localNews(s: SectionSignals): SectionResult | null {
  const T = tables();
  return labelsOf(s).some(([, labels]) => labels.some((l) => T.local.has(foldLabel(l)))) ? ownNews(s, T, "local") : null;
}

/** Several countries as one: whoever is at home in any of them has a story from home. */
const joined = (codes: readonly string[]): string => [...new Set(codes.flatMap((c) => c.split("+")))].join("+");

/** News of a country, or of the world if it is no single one. */
function about(country: string | null, source: SectionSource): RubricResult {
  return country === EVERYWHERE ? { section: "world", source } : { section: "national", ...(country ? { country } : {}), source };
}

/** What the publisher's own words come to. */
function classifyRubric(s: SectionSignals, places: EntityIndex, T: Tables): RubricResult | null {
  const home = countryOfOutlet(s.url, s);
  // "Inland" is never said without whose, else it would be at home for everybody.
  const filedUnder = (section: RubricId, source: SectionSource, country = home): RubricResult =>
    section === "national" ? (country ? about(country, source) : (ownNews(s, T, source) ?? about(null, source))) : section === "world" ? { ...worldly(s, home, places, T), source } : { section, source };
  /** A crime, an accident: of the country it happened in. */
  const happened = (): RubricResult => {
    const lean = leanOf(s, home, places, T, "places");
    return lean ? about(lean, "news") : (whoseNews(s, places, T, "news") ?? about(null, "news"));
  };

  let politics = false;
  let news = false;
  let mixed = false;
  // "Lokales": at home for the outlet, however far away what the headline names.
  let local = false;
  // A section that was named, but not clearly enough to stop looking.
  let fallback: RubricResult | null = null;
  const sources = labelsOf(s);
  for (const [source, labels] of sources) {
    const found = readLabels(labels, s.language ?? null, places, T);
    politics ||= found.politics;
    news ||= found.news;
    mixed ||= found.mixed;
    local ||= labels.some((l) => T.local.has(foldLabel(l)));
    const [named] = found.sections;
    if (!named) continue;
    const { section } = named;
    const result = filedUnder(section, source, named.country);
    const isPlace = section === "national" || section === "world";
    const tagBag = source === "ld" && found.sections.length > 1;
    if (!tagBag && (isPlace || !(politics || news))) {
      const said = contestedBy(section, s, sources.flatMap(([, l]) => l), T);
      return said ? filedUnder(said, "keywords") : result;
    }
    fallback ??= result;
  }

  if (politics) {
    const lean = leanOf(s, home, places, T, "anything");
    if (lean !== null) return about(lean, "politics");
  }
  if (news) return happened();
  if (fallback) return fallback;
  if (mixed && !politics) {
    // The keywords say it as plainly as a rubric would: "Panorama", tagged "Wetter".
    if ((s.tags ?? []).some((t) => T.news.has(foldLabel(t)))) return happened();
    const lean = local ? null : leanOf(s, home, places, T, "places");
    if (lean) return about(lean, "mixed");
  }
  // Politics that names both sides or neither stays open (`openPolitics`): single words of the
  // headline would only pick one. That it isn't about home is said all the same.
  if (politics) return { section: null, ...(home ? { country: home } : s.language ? { language: s.language } : {}), source: "politics" };
  return tagSection(s, home, places, T, local);
}

/** What the page and the address say of the section, the most direct statement first. */
function labelsOf(s: SectionSignals): [SectionSource, readonly string[]][] {
  return [
    ["ld", s.ldSections ?? []],
    ["breadcrumb", s.breadcrumb ?? []],
    ["meta", s.metaSections ?? []],
    ["url", pathLabels(s.url)],
  ];
}

/** Whether all the publisher says is "Panorama" or the like. */
const isMixedBag = (s: SectionSignals, T: Tables): boolean => labelsOf(s).some(([, labels]) => labels.some((l) => T.mixed.has(foldLabel(l))));

/**
 * Where a story stands for somebody at home in `home` (an ISO 3166 code): a country's own affairs
 * under `national` if it is theirs, else under `world`. What is known of somebody else's village is only that it is one: that is no news of the world.
 */
export function placedSection({ section, country, language, by }: NonNullable<NewsItem["filed"]>, home: string | null): SectionId | undefined {
  const isKnown = home !== null && (country !== undefined || language !== undefined);
  const isHome = isKnown && (country !== undefined ? country.split("+").includes(home) : languageOfCountry(home) === language);
  if (section === "national") return !isKnown || isHome ? "national" : by === "local" ? undefined : "world";
  if (section === "world") return isHome ? "national" : "world";
  // Politics nobody could place, of an outlet from abroad.
  return section ?? (isKnown && !isHome ? "world" : undefined);
}

/** Whether no word of the publisher names the section: what the story is about led to it, or that it is local news from somewhere. */
export const isDeduced = ({ by }: NonNullable<NewsItem["filed"]>): boolean => by === "topics" || by === "words" || by === "local";

/** What a source's labels name: the sections in order of appearance, and the labels that only narrow it down. */
function readLabels(
  labels: readonly string[],
  language: string | null,
  places: EntityIndex,
  T: Tables,
): { sections: { section: RubricId; country?: string }[]; politics: boolean; news: boolean; mixed: boolean } {
  const sections = new Map<string, { section: RubricId; country?: string }>();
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
function worldly(s: SectionSignals, home: string | null, places: EntityIndex, T: Tables): Pick<RubricResult, "section" | "country"> {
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

/**
 * The countries tags and headline name, joined by `+`: whoever is at home in one of them has a story from home. Words
 * for a country's institutions ("Bundesrat") mean those of the outlet's. Null: none.
 */
function countriesNamed(s: SectionSignals, places: EntityIndex, T: Tables): string | null {
  const own = [...(s.tags ?? []), s.title ?? ""].flatMap(phrases).some((w) => T.institutions.has(w)) ? countryOfOutlet(s.url, s) : null;
  const codes = new Set([...(own ? [own] : []), ...namedCountries(s, places, T, "anything").flatMap((c) => c.split("+"))]);
  return codes.size === 0 ? null : [...codes].join("+");
}

/** The topics on one side: those under one root, or under any of those that lead to a country. */
interface Side {
  /** Of several `byCountry` ones, the first: they lead to the same place. */
  root: TopicRoot;
  kinds: (TopicKind | undefined)[];
  weight: number;
}

/**
 * What a story's topics and the subjects its headline names have to say on its section, the strongest side first. A topic the headline
 * names weighs more than one that is a tag only: publishers tag whatever a story touches on. Not one that only describes something else
 * there: "Pflegehelferin in den Irak abgeschoben" is about no nursing.
 */
function votesOf(s: SectionSignals, places: EntityIndex): { sides: Side[]; total: number } {
  const { inHeadline } = getConfig().pipeline.sectionClassifier.topicVotes;
  const named = new Map(spotTopics(places, { title: s.title ?? "", teaser: "", language: s.language ?? null }).map((t) => [t.id, t.isAttribute ? 1 : inHeadline]));
  const sides = new Map<TopicRoot | "country", Side>();
  let total = 0;
  for (const id of new Set([...(s.topics ?? []), ...named.keys()])) {
    const root = rootOf(places, id);
    const entity = places.get(id);
    // "Opinion", "society", the paper itself: no subject this could be instead.
    if (!root && entity && (entity.general || entity.kind === "org")) continue;
    const weight = entity?.kind === "place" ? 1 : (named.get(id) ?? 1);
    total += weight;
    if (!root) continue;
    const key = root.byCountry ? "country" : root;
    const side = sides.get(key) ?? { root, kinds: [], weight: 0 };
    side.kinds.push(entity?.kind);
    side.weight += weight;
    sides.set(key, side);
  }
  const strength = (v: Side): number => v.weight + (v.root.byCountry ? 0.5 : 0); // of equals the event, not what it is about: a theft at a petrol station
  return { sides: [...sides.values()].sort((a, b) => strength(b) - strength(a)), total };
}

/**
 * The root a story's topics agree on, or null: one of many tags mustn't decide ("Deutsche Bahn", one of eight on an essay about
 * parents). It takes a good share of all topics — or several of one root, clearly more than of any other. And a company or a
 * product alone (`loneKinds`) says nothing about the subject (`TopicRoot.byIndustry`).
 */
function leading({ sides, total }: { sides: readonly Side[]; total: number }): TopicRoot | null {
  const { minShare, agreeing, agreeingShare, agreeingLead, loneKinds } = getConfig().pipeline.sectionClassifier.topicVotes;
  const [best, second] = sides;
  if (!best || (second?.weight === best.weight && !best.root.byCountry)) return null;
  if (best.root.byIndustry && best.kinds.every((kind) => kind !== undefined && loneKinds.includes(kind))) return null;
  const isAgreed = best.kinds.length >= agreeing && best.weight >= agreeingShare * total && best.weight >= agreeingLead * (second?.weight ?? 0);
  return best.weight >= minShare * total || isAgreed ? best.root : null;
}

/**
 * Whether the words say that something happened, where no topic does: the headline names what is too general for a topic but leaves no
 * doubt that it is news of a country ("Regierung", "Krieg"; `TopicEntity.isNews`), or the teaser's first sentence names a crime, an
 * accident, a war, a matter of politics. Good enough for the country it is about, which is all that is made of it: as a subject a
 * teaser's words are wrong too often.
 */
function isNewsByWords(s: SectionSignals, places: EntityIndex): boolean {
  const language = s.language ?? null;
  const [first = ""] = (s.teaser ?? "").split(/(?<=[.!?]) /, 1);
  const topics = spotTopics(places, { title: first, teaser: "", language }).map((t) => t.id);
  return namesNews(places, s.title ?? "", language) || (topics.length > 0 && topics.every((id) => !rootOf(places, id) || rootOf(places, id)!.byCountry) && topics.some((id) => rootOf(places, id)));
}

/** The root a topic lies under, if it does. */
function rootOf(places: EntityIndex, id: TopicId): TopicRoot | undefined {
  const top = topOf(places, id);
  return TOPIC_ROOTS.find((r) => r.id === top);
}

/** The broadest topic a topic is filed under; itself if there is none. */
function topOf(places: EntityIndex, id: TopicId): TopicId {
  const seen = new Set<TopicId>();
  let at = places.get(id);
  while (at?.parent && !seen.has(at.id)) {
    seen.add(at.id);
    at = places.get(at.parent) ?? undefined;
  }
  return at?.id ?? id;
}

/** The section a story's keywords speak for against a doubtful label, or null: the label stands. */
function contestedBy(section: RubricId, s: SectionSignals, labels: readonly string[], T: Tables): RubricId | null {
  const { contestedSections, contestingKeywords } = getConfig().pipeline.sectionClassifier;
  if (!contestedSections.includes(section)) return null;
  const said = new Set(labels.map(foldLabel)); // the harvester puts the labels among the keywords
  const votes = new Map<RubricId, number>();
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
): RubricResult | null {
  const votes = new Map<RubricId, number>();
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
 *
 * And only the address of the outlet itself is that of its country. Services that pass on what others publish like endings that complete a word:
 * youtu.be isn't Belgian, nor redd.it Italian. So the ending doesn't count at a carrier, an archive or a shortener the app knows for what it
 * is, nor where the story's language isn't known to be the one spoken there — unless its page has declared itself a dated article: La
 * Presse writes French under `.ca`.
 */
export function countryOfOutlet(url: string, { language, claim }: Pick<SectionSignals, "language" | "claim"> = {}): string | null {
  const tld = tldOf(url);
  if (tld.length !== 2 || tables().genericTlds.has(tld)) return null;
  const host = new URL(url).hostname;
  if (isCarrier(host) || noNewsKind(`https://${host}/`) !== null || hostMatches(url, getConfig().url.shortenerHosts)) return null;
  const country = getConfig().pipeline.sectionClassifier.tldCountries[tld] ?? tld.toUpperCase();
  const isArticle = claim === "news" || claim === "article";
  return isArticle || (language && languageOfCountry(country) === language) ? country : null;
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
