import type { NewsItem } from "../domain/models.js";
import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import { cachedOutlets } from "../discovery/WikidataClient.js";
import { SourceBook } from "../sources/SourceBook.js";
import { storyGate, type StoryGate } from "../sources/gate.js";
import { siteOf } from "../sources/sourceKind.js";
import { atLeast, standingOfSite, type SourceLookup, type Standing } from "../sources/standing.js";
import { domainOf } from "../util/url.js";
import { primarySources, regionalOutlets, SatireSources } from "./OutletListStore.js";
import { SharedPostsStore } from "./SharedPostsStore.js";

/**
 * The one place where everything that says who is a newsroom comes together: the
 * evidence (`SourceBook`), the user's own marks — main sources and regional outlets, not
 * the ones this app ships — and the catalogue "Find news sources" has stored, if it was
 * ever opened. Reads storage only.
 */
export async function loadSources(storage: StorageFacade, book?: SourceBook): Promise<SourceLookup> {
  return (await loadSourcesOf(storage, book)).known;
}

/** The same, with every site that anything is known about. */
async function loadSourcesOf(storage: StorageFacade, book?: SourceBook): Promise<{ sites: Set<string>; known: SourceLookup }> {
  const [notes, main, regional, listed] = await Promise.all([
    book ?? SourceBook.open(storage),
    primarySources(storage).list(),
    regionalOutlets(storage).list(),
    cachedOutlets(storage),
  ]);
  const chosen = new Set([...main, ...regional].flatMap((id) => (id.includes("@") ? (notes.voiceOf(id) ?? []) : siteOf(id))));
  const catalogue = new Set(listed.flatMap((o) => (o.kind === "outlet" && o.website ? siteOf(domainOf(o.website)) : [])));
  const worked = new Map<string, Standing>();
  const known: SourceLookup = {
    voiceOf: (acct) => notes.voiceOf(acct),
    site(site) {
      // During a run the evidence still grows: only a finished one is worked out once.
      const before = book ? undefined : worked.get(site);
      if (before) return before;
      const standing = standingOfSite(notes.facts(site), { chosen: chosen.has(site), listed: catalogue.has(site) });
      worked.set(site, standing);
      return standing;
    },
  };
  return { sites: new Set([...notes.sites(), ...chosen, ...catalogue]), known };
}

/**
 * Every site known as a newsroom at the moment, as outlet ids (`pipeline/outletIdentity`):
 * whose stories may come in through a hashtag (docs/HASHTAG-FOLLOW.md §3). Satire never counts.
 */
export async function recognisedOutlets(storage: StorageFacade): Promise<ReadonlySet<string>> {
  const [book, satire] = await Promise.all([SourceBook.open(storage), new SatireSources(storage).ids()]);
  const { sites, known } = await loadSourcesOf(storage, book);
  return new Set([...sites].filter((site) => !satire.has(site) && atLeast(known.site(site), "probable")));
}

/** What the page leaves out as things are now, and what each story's source stands for. */
export async function loadStoryGate(storage: StorageFacade, book?: SourceBook): Promise<StoryGate> {
  const [mode, known] = await Promise.all([new SharedPostsStore(storage).load(), loadSources(storage, book)]);
  return storyGate(mode, known);
}

/** The gate as a page last loaded it, for questions that can't wait: read anew for every edition (`EditionDesk`). */
export class PageGate {
  private gate: StoryGate | null = null;

  constructor(private readonly storage: StorageFacade) {}

  async load(): Promise<StoryGate> {
    return (this.gate = await loadStoryGate(this.storage));
  }

  /** Whether the page must do without this story. */
  hides(item: NewsItem): boolean {
    return this.gate !== null && this.gate.problem(item) !== null;
  }
}
