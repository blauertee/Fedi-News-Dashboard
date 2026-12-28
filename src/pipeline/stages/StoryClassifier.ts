import { rubricOf, type NewsItem } from "../../domain/models.js";
import type { OutletLists } from "../../app/OutletListStore.js";
import type { PageMetadata } from "./MetadataEnricher.js";
import { isOwnAdvert, type OwnWords } from "./ownAdvert.js";
import type { SourceBook } from "../../sources/SourceBook.js";
import type { EntityIndex } from "../../topics/EntityIndex.js";
import { classifySection, countryOfOutlet, isDeduced, localNews, openPolitics, placedSection, sectionBetween, sectionByTopics, sectionOfRubric, type SectionResult } from "./SectionClassifier.js";
import { flagStory } from "./StoryFlagger.js";
import type { SectionSignals } from "./SectionClassifier.js";
import { matchesOutlet, outletIdentity } from "../outletIdentity.js";
import { siteOf } from "../../sources/sourceKind.js";
import { debug } from "../../util/debug.js";

/** What is known about an item's story besides the item itself. */
export interface StoryContext {
  /** The article's address after redirects. */
  url: string;
  /** The page's metadata, or null when it couldn't be read — URL, outlet and tags then have to do. */
  page: PageMetadata | null;
  /** The sharing post's plain text. */
  postText: string;
  /** There is no article: the post asks for money for whoever wrote it (`statusLinks.isPlea`). */
  isPlea?: true;
  /** There is one: what its site says it is about. */
  own?: OwnWords;
}

/**
 * Pipeline stage 5b. Gives a finished item its front-page `section` and its
 * `flags`, in place: `SectionClassifier` and `StoryFlagger` with this item's
 * outlet looked up in the outlet lists. Runs after tagging, before the item is
 * ranked and emitted. A story that says nothing of its section gets the one nearly all
 * others of its outlet are in, if `book` knows one; else the one its topics lead to; else what the countries it names
 * make of it; and if its outlet has it among its local news, it is at least news of that country.
 */
export function classifyStory(item: NewsItem, ctx: StoryContext, lists: OutletLists, places: EntityIndex, book?: SourceBook): void {
  const satire = isSatire(item, lists, book);
  const result = sectionOf(item, ctx, places);
  const filed = result?.section ? result : openFiling(signalsOf(item, ctx), result ? null : usualFiling(item, places, book), result, places);
  fileStory(item, filed);
  // Only what the publisher said: what is usual must not confirm itself. As its outlet sees it: a
  // German one's report from Vienna is news from abroad there, wherever it is read.
  if (result?.section && result.source !== "topics" && !item.viaTag) {
    const seen = placedSection({ section: result.section, ...(result.country ? { country: result.country } : {}) }, countryOfOutlet(ctx.url, signalsOf(item, ctx)));
    const rubric = seen && rubricOf(seen);
    if (rubric) book?.classified(ctx.url, rubric);
  }

  const flags = flagStory({
    url: ctx.url,
    title: item.title,
    teaser: item.description,
    postText: ctx.postText,
    ...(satire === undefined ? {} : { satireOutlet: satire }),
    ...(ctx.page ? { page: ctx.page } : {}),
    ...(ctx.isPlea || (ctx.own && isOwnAdvert(item.outletDomain, item.outletName, ctx.own)) ? { isPlea: true } : {}),
  });
  if (flags) item.flags = flags;
  else delete item.flags;
  debug.sample("section", {
    url: item.canonicalUrl,
    section: filed?.section ?? null,
    country: filed?.country ?? filed?.language ?? null,
    source: filed?.source ?? null,
    ld: ctx.page?.ldSections,
    breadcrumb: ctx.page?.breadcrumb,
    meta: ctx.page?.metaSections,
    flags: item.flags,
  });
}

/** Where a story stands that its publisher files under no section (`said`: nothing, or "Politik" and no more). */
function openFiling(s: SectionSignals, usual: Filing | null, said: SectionResult | null, places: EntityIndex): Filing | null {
  return usual ?? sectionByTopics(s, places) ?? (said?.source === "politics" ? openPolitics(s, places) : sectionBetween(s, places)) ?? localNews(s) ?? said;
}

/** Which section the item belongs to by what its publisher says, and what said so. */
export function sectionOf(item: SectionedItem, ctx: Pick<StoryContext, "url" | "page">, places: EntityIndex): SectionResult | null {
  return classifySection(signalsOf(item, ctx), places);
}
type SectionedItem = Pick<NewsItem, "tags" | "title" | "description" | "lang" | "topics" | "claim">;

/** Everything there is to go by. */
export function signalsOf(item: SectionedItem, ctx: Pick<StoryContext, "url" | "page">): SectionSignals {
  return {
    url: ctx.url,
    ldSections: ctx.page?.ldSections ?? [],
    breadcrumb: ctx.page?.breadcrumb ?? [],
    metaSections: ctx.page?.metaSections ?? [],
    tags: item.tags,
    title: item.title,
    teaser: item.description,
    language: item.lang ?? null,
    topics: item.topics,
    ...(item.claim ? { claim: item.claim } : {}),
  };
}

/**
 * What nearly all stories of the outlet are filed under (`SourceBook.usualSection`), for one that says
 * nothing. A country's own affairs only with the country: without it they would be home news to
 * everybody, and an outlet whose address names none (`.com`) may be from anywhere. (Its language would do as elsewhere,
 * but such an outlet's habit says less than the topics that are asked next: npr.org is mostly politics, and football, too.)
 */
function usualFiling(item: SectionedItem & Pick<NewsItem, "outletDomain">, places: EntityIndex | undefined, book: SourceBook | undefined): Filing | null {
  const rubric = book?.usualSection(item.outletDomain), url = `https://${item.outletDomain}/`;
  const signals = signalsOf(item, { url, page: null });
  if (rubric !== "national") return rubric ? { section: sectionOfRubric(rubric, signals, places), source: "usual" } : null;
  const country = countryOfOutlet(url, signals);
  return country ? { section: rubric, country, source: "usual" } : null;
}
/** Where a story stands and what says so; `usual`: that nearly all others of its outlet stand there. */
type Filing = Omit<SectionResult, "source"> & { source: SectionResult["source"] | "usual" };

/** Note what a story says of its section; where it stands follows (`section`, for now as if everybody were at home here). */
function fileStory(item: NewsItem, filing: Filing | null): void {
  const { section = null, country, language, source } = filing ?? {};
  const filed = { ...(section ? { section } : {}), ...(country ? { country } : {}), ...(language ? { language } : {}), ...(source === "topics" || source === "tags" || source === "words" || source === "local" ? { by: source } : {}) };
  if (Object.keys(filed).length > 0) item.filed = filed;
  else delete item.filed;
  const placed = placedSection(filed, null);
  if (placed) item.section = placed;
  else delete item.section;
}

/**
 * Apply the current outlet lists to an item classified earlier — an outlet can
 * be recognised as satire, or turn out to write about one thing only, after its stories arrived.
 * A story that has a section from its publisher keeps it, and so does one whose topics name the same.
 */
export function applyOutletLists(item: NewsItem, lists: OutletLists, book?: SourceBook): void {
  const satire = isSatire(item, lists, book);
  const usual = (item.filed && !isDeduced(item.filed)) || item.viaTag ? null : usualFiling(item, undefined, book);
  if (usual && rubricOf(usual.section!) !== rubricOf(item.filed?.section ?? "")) fileStory(item, usual);
  if (satire === true && !item.flags?.satire) item.flags = { ...item.flags, satire: true };
  if (satire === false && item.flags?.satire) {
    const { satire: _, ...flags } = item.flags;
    if (Object.keys(flags).length > 0) item.flags = flags;
    else delete item.flags;
  }
}

/**
 * Whether a story's outlet is satire: by its site, or by who posted it. False: the user said it
 * isn't. Undefined: nobody says so. A satire account that passes on a newspaper's article doesn't
 * make that satire: if the site's own account (`SourceBook.voiceOf`) posted it as well, it is the site's.
 */
export function isSatire(item: Pick<NewsItem, "outletDomain" | "sharers">, { satire, notSatire }: OutletLists, book?: SourceBook): boolean | undefined {
  const outlet = outletIdentity(item);
  if (matchesOutlet(outlet, notSatire)) return false;
  if (matchesOutlet({ ...outlet, accounts: [] }, satire)) return true;
  const site = siteOf(outlet.domain);
  const voices = outlet.accounts.map((acct) => ({ of: book?.voiceOf(acct) ?? null, joking: satire.has(acct) }));
  if (voices.some((v) => !v.joking && v.of === site)) return undefined;
  return voices.some((v) => v.joking || (v.of !== null && satire.has(v.of))) || undefined;
}
