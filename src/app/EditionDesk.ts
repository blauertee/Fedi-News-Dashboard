import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import type { NewsPool } from "./NewsPool.js";
import type { StorySteering } from "./StorySteering.js";
import type { ReadHistoryStore } from "./ReadHistoryStore.js";
import type { CurrentEdition, EditionStore } from "./EditionStore.js";
import { primarySources } from "./OutletListStore.js";
import { compose, hash, previewUpdate, type EditionContext, type UpdatePreview } from "../ui/editionLogic.js";
import { storyMatcher } from "../pipeline/StoryClusterer.js";
import { followUpMatcher } from "../pipeline/followUps.js";
import { outletRank } from "../pipeline/outletIdentity.js";
import { attempt } from "../util/attempt.js";

/**
 * Where editions are made: hands the composer everything it asks for — which
 * items are one story, the user's main sources, what was read, sent away or
 * blocked — and stores the result. DOM-free.
 */
export class EditionDesk {
  constructor(
    private readonly deps: {
      storage: StorageFacade;
      pool: NewsPool;
      editions: EditionStore;
      history: ReadHistoryStore;
      steering: StorySteering;
      /** Score the pool by the interests as they are now (`StatsUpdater.rescore`). */
      rescore?: () => Promise<void>;
      now?: () => number;
    },
  ) {}

  /** Whether `least` stories or more have reached the pool since `current` was made — an upper bound for `preview`, at next to no cost. */
  hasArrivals(current: CurrentEdition, least: number): boolean {
    const known = new Set(current.edition.known);
    let left = least;
    return this.deps.pool.currentItems.some((i) => !known.has(hash(i.canonicalUrl)) && --left <= 0);
  }

  /** What a new edition would bring compared with `current`. */
  async preview(current: CurrentEdition | null): Promise<UpdatePreview> {
    const items = this.deps.pool.currentItems;
    let edition = current?.edition ?? null;
    if (edition && current?.provisional) {
      // The pool was still being filled: what is older than the edition came late, but is no news.
      const { composedAt } = edition;
      const older = items.filter((i) => Date.parse(i.sourcePostCreatedAt) <= composedAt);
      edition = { ...edition, known: [...edition.known, ...older.map((i) => hash(i.canonicalUrl))] };
    }
    const context = await this.context(false);
    await breath();
    return previewUpdate(items, edition, context);
  }

  /** How many new stories that would be (`qualifyingCount`). */
  async count(current: CurrentEdition | null): Promise<number> {
    return (await this.preview(current)).newUrls.length;
  }

  /**
   * Compose the edition after `previous` and make it the current one — or take
   * the one another tab has made meanwhile. Null when there is no story for it.
   * `partial`: the pool is still being filled, so a first edition is provisional.
   */
  compose(previous: CurrentEdition | null, partial = false): Promise<CurrentEdition | null> {
    // A provisional edition is made anew, not continued.
    const before = previous?.provisional ? null : (previous?.edition ?? null);
    return this.deps.editions.next(previous?.edition.id ?? null, async () => {
      await attempt("score by today's interests", this.deps.rescore?.() ?? Promise.resolve());
      const context = await this.context(true);
      await breath();
      const pool = this.deps.pool.currentItems;
      const edition = compose(pool, before, context);
      return edition.blocks.length === 0 ? null : { edition, pool, provisional: partial && before === null };
    });
  }

  /** `followUps` takes a second look at the whole pool; the preview, which only counts, does without. */
  private async context(followUps: boolean): Promise<EditionContext> {
    const { storage, pool, history, steering } = this.deps;
    const now = (this.deps.now ?? Date.now)();
    const [main, read] = await Promise.all([primarySources(storage).list(), history.list(now), steering.load()]);
    pool.markRead(read.map((r) => r.url));
    const items = pool.currentItems;
    const stories = storyMatcher(items, { leadRank: outletRank(main) });
    return {
      now,
      primarySources: new Set(main),
      excluded: (item) => steering.excludes(item),
      cluster: stories.cluster,
      sameStory: stories.sameStory,
      ...(followUps && read.length > 0 ? { followUpOf: followUpMatcher(items, read, now) } : {}),
    };
  }
}

/** Let the browser react between two pieces of work that each keep a slow computer busy for a while. */
function breath(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve));
}
