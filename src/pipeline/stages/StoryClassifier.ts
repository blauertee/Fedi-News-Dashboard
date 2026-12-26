import type { NewsItem, SectionId } from "../../domain/models.js";
import type { OutletLists } from "../../app/OutletListStore.js";
import type { PageMetadata } from "./MetadataEnricher.js";
import type { SourceBook } from "../../sources/SourceBook.js";
import { classifySection, type SectionResult, type SectionSource } from "./SectionClassifier.js";
import { flagStory } from "./StoryFlagger.js";
import { matchedOutletId, matchesOutlet, outletIdentity } from "../outletIdentity.js";
import { getConfig } from "../../config/Config.js";
import { debug } from "../../util/debug.js";

/** Sections given for want of a better sign. */
const DEFAULTS: readonly SectionSource[] = ["outlet", "regional"];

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
export function classifyStory(item: NewsItem, ctx: StoryContext, lists: OutletLists, book?: SourceBook): void {
  const outlet = outletIdentity(item);
  const result = sectionOf(item, ctx, lists);
  const usual = result ? undefined : book?.usualSection(item.outletDomain);
  if (result) item.section = result.section;
  else if (usual) item.section = usual;
  else delete item.section;
  // Only what the story itself said: a default must not confirm itself.
  if (result && !DEFAULTS.includes(result.source) && !item.viaTag) book?.classified(ctx.url, result.section);

  const flags = flagStory({
    url: ctx.url,
    title: item.title,
    postText: ctx.postText,
    satireOutlet: matchesOutlet(outlet, lists.satire),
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
export function sectionOf(item: SectionedItem, ctx: Pick<StoryContext, "url" | "page">, lists: Pick<OutletLists, "regional">): SectionResult | null {
  const outlet = outletIdentity(item);
  const { sections } = getConfig().pipeline.outlets;
  const sectionId = matchedOutletId(outlet, { has: (id) => Object.hasOwn(sections, id) });
  const outletSection: SectionId | undefined = sectionId ? sections[sectionId] : undefined;
  return classifySection({
    url: ctx.url,
    ldSections: ctx.page?.ldSections ?? [],
    breadcrumb: ctx.page?.breadcrumb ?? [],
    metaSections: ctx.page?.metaSections ?? [],
    tags: item.tags,
    title: item.title,
    regional: matchesOutlet(outlet, lists.regional),
    ...(outletSection ? { outletSection } : {}),
  });
}
type SectionedItem = Pick<NewsItem, "outletDomain" | "sharers" | "tags" | "title">;

/**
 * Apply the current outlet lists to an item classified earlier — an outlet can
 * be marked as regional, recognised as satire, or turn out to write about one thing only, after its stories arrived.
 * Only adds: a story that has a section keeps it.
 */
export function applyOutletLists(item: NewsItem, lists: OutletLists, book?: SourceBook): void {
  const outlet = outletIdentity(item);
  if (!item.section && matchesOutlet(outlet, lists.regional)) item.section = "region";
  const usual = item.section || item.viaTag ? undefined : book?.usualSection(item.outletDomain);
  if (usual) item.section = usual;
  if (!item.flags?.satire && matchesOutlet(outlet, lists.satire)) item.flags = { ...item.flags, satire: true };
}
