import type { NewsItem, SectionId } from "../../domain/models.js";
import type { OutletLists } from "../../app/OutletListStore.js";
import type { PageMetadata } from "./MetadataEnricher.js";
import type { SourceBook } from "../../sources/SourceBook.js";
import type { EntityIndex } from "../../topics/EntityIndex.js";
import { classifySection, placedSection, type SectionResult } from "./SectionClassifier.js";
import { flagStory } from "./StoryFlagger.js";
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
}

/**
 * Pipeline stage 5b. Gives a finished item its front-page `section` and its
 * `flags`, in place: `SectionClassifier` and `StoryFlagger` with this item's
 * outlet looked up in the outlet lists. Runs after tagging, before the item is
 * ranked and emitted. A story that says nothing of its section gets the one nearly all
 * others of its outlet are in, if `book` knows one.
 */
export function classifyStory(item: NewsItem, ctx: StoryContext, lists: OutletLists, places: EntityIndex, book?: SourceBook): void {
  const satire = isSatire(item, lists, book);
  const result = sectionOf(item, ctx, places);
  const usual = result ? undefined : book?.usualSection(item.outletDomain);
  fileStory(item, result ?? (usual ? { section: usual } : {}));
  // Only what the story itself said: what is usual must not confirm itself.
  if (result?.section && !item.viaTag) book?.classified(ctx.url, result.section);

  const flags = flagStory({
    url: ctx.url,
    title: item.title,
    teaser: item.description,
    postText: ctx.postText,
    ...(satire === undefined ? {} : { satireOutlet: satire }),
    ...(ctx.page ? { page: ctx.page } : {}),
  });
  if (flags) item.flags = flags;
  else delete item.flags;
  debug.sample("section", {
    url: item.canonicalUrl,
    section: result?.section ?? null,
    source: result?.source ?? (usual ? "usual" : null),
    ld: ctx.page?.ldSections,
    breadcrumb: ctx.page?.breadcrumb,
    meta: ctx.page?.metaSections,
    flags: item.flags,
  });
}

/** Which section the item belongs to by what is known of it, and what said so. */
export function sectionOf(item: SectionedItem, ctx: Pick<StoryContext, "url" | "page">, places: EntityIndex): SectionResult | null {
  return classifySection({
    url: ctx.url,
    ldSections: ctx.page?.ldSections ?? [],
    breadcrumb: ctx.page?.breadcrumb ?? [],
    metaSections: ctx.page?.metaSections ?? [],
    tags: item.tags,
    title: item.title,
    language: item.lang ?? null,
  }, places);
}
type SectionedItem = Pick<NewsItem, "tags" | "title" | "lang">;

/** Note what a story says of its section; where it stands follows (`section`, for now as if everybody were at home here). */
function fileStory(item: NewsItem, { section, country }: { section?: SectionId | null; country?: string }): void {
  const filed = { ...(section ? { section } : {}), ...(country ? { country } : {}) };
  if (Object.keys(filed).length > 0) item.filed = filed;
  else delete item.filed;
  const placed = placedSection(filed, null);
  if (placed) item.section = placed;
  else delete item.section;
}

/**
 * Apply the current outlet lists to an item classified earlier — an outlet can
 * be recognised as satire, or turn out to write about one thing only, after its stories arrived.
 * A story that has a section keeps it.
 */
export function applyOutletLists(item: NewsItem, lists: OutletLists, book?: SourceBook): void {
  const satire = isSatire(item, lists, book);
  const usual = item.filed || item.viaTag ? undefined : book?.usualSection(item.outletDomain);
  if (usual) fileStory(item, { section: usual });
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
