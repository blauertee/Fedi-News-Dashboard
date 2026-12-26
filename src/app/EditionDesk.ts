import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import type { NewsPool } from "./NewsPool.js";
import type { StorySteering } from "./StorySteering.js";
import type { StoryLanguageStore } from "./StoryLanguageStore.js";
import type { PageGate } from "./loadStoryGate.js";
import type { ReadHistoryStore } from "./ReadHistoryStore.js";
import type { CurrentEdition, EditionStore } from "./EditionStore.js";
import type { NewsItem } from "../domain/models.js";
import { primarySources } from "./OutletListStore.js";
import { compose, previewUpdate, type EditionContext, type UpdatePreview } from "../ui/editionLogic.js";
import { storyMatcherInSlices, type StoryMatcher } from "../pipeline/StoryClusterer.js";
import { followUpMatcher } from "../pipeline/followUps.js";
import { outletRank } from "../pipeline/outletIdentity.js";
import { readHashtagState } from "../hashtags/HashtagStore.js";
import { bringsStories } from "../hashtags/state.js";
import { tagKey } from "../hashtags/specificity.js";
import { attempt } from "../util/attempt.js";
import { breath } from "../util/breath.js";
import { hash } from "../util/hash.js";

/**
 * Where editions are made: hands the composer everything it asks for — which
 * items are one story, the user's main sources, what was read, sent away, blocked,
 * is in a language they don't want or comes from no newsroom — and stores the result. DOM-free.
 */
export class EditionDesk {
  /** Which stories the pool holds, as last worked out: "3 new stories" and the edition that shows them ask the same. */
  private matched: { items: readonly NewsItem[]; count: number; shown: number; main: string; stories: StoryMatcher } | null = null;

  constructor(
    private readonly deps: {
      storage: StorageFacade;
      pool: NewsPool;
      editions: EditionStore;
      history: ReadHistoryStore;
      steering: StorySteering;
      /** As last loaded; read anew for every edition. */
      languages: StoryLanguageStore;
      sources: PageGate;
      /** Score the pool by the interests as they are now (`StatsUpdater.rescore`). */
      rescore?: () => Promise<void>;
      now?: () => number;
    },
  ) {}

  /** Whether `least` stories or more have reached the pool since `current` was made — an upper bound for `preview`, at next to no cost. */
  hasArrivals(current: CurrentEdition, least: number): boolean {
    const known = new Set(current.edition.known);
    const { pool, languages, sources } = this.deps;
    let left = least;
    return pool.currentItems.some((i) => !languages.hides(i) && !sources.hides(i) && !known.has(hash(i.canonicalUrl)) && --left <= 0);
  }

  /** What a new edition would bring compared with `current`. */
  async preview(current: CurrentEdition | null): Promise<UpdatePreview> {
    const { items, context } = await this.prepare(false);
    let edition = current?.edition ?? null;
    if (edition && current?.provisional) {
      // The pool was still being filled: what is older than the edition came late, but is no news.
      const { composedAt } = edition;
      const older = items.filter((i) => Date.parse(i.sourcePostCreatedAt) <= composedAt);
      edition = { ...edition, known: [...edition.known, ...older.map((i) => hash(i.canonicalUrl))] };
    }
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
      const { items, context } = await this.prepare(true);
      await breath();
      const edition = compose(items, before, context);
      return edition.blocks.length === 0 ? null : { edition, pool: items, provisional: partial && before === null };
    });
  }

  /** The pool as it is now, and what the composer asks about it. `followUps` takes a second look at the whole pool; the preview, which only counts, does without. */
  private async prepare(followUps: boolean): Promise<{ items: readonly NewsItem[]; context: EditionContext }> {
    const { storage, pool, history, steering, languages, sources } = this.deps;
    const now = (this.deps.now ?? Date.now)();
    const [main, read, hashtags, gate] = await Promise.all([
      primarySources(storage).list(),
      history.list(now),
      readHashtagState(storage),
      sources.load(),
      steering.load(),
      languages.load(),
    ]);
    pool.markRead(read.map((r) => r.url));
    const items = [...pool.currentItems]; // more may arrive meanwhile
    // Matched among themselves: an article the page leaves out would otherwise keep two others apart.
    const isShown = (item: NewsItem): boolean => !languages.hides(item) && gate.problem(item) === null;
    const stories = await this.storiesIn(pool.currentItems, isShown, main);
    const followUpOf = followUps && read.length > 0 ? await followUpMatcher(items, read, now) : null;
    return {
      items,
      context: {
        now,
        primarySources: new Set(main),
        // A hashtag given up: what it brought goes with the next edition.
        excluded: (item) =>
          steering.excludes(item) || !isShown(item) || (item.viaTag !== undefined && !bringsStories(hashtags, tagKey(item.viaTag))),
        standingOf: (item) => gate.standingOf(item),
        cluster: stories.cluster,
        sameStory: stories.sameStory,
        ...(followUpOf ? { followUpOf } : {}),
      },
    };
  }

  /** The matcher for what is shown of the pool — the one from before, as long as neither has changed (the pool grows in place, or is replaced). */
  private async storiesIn(items: readonly NewsItem[], isShown: (item: NewsItem) => boolean, main: readonly string[]): Promise<StoryMatcher> {
    const shown = items.filter(isShown);
    const known = { items, count: items.length, shown: shown.length, main: main.join() };
    const { matched } = this;
    if (matched && matched.items === items && matched.count === known.count && matched.shown === known.shown && matched.main === known.main) return matched.stories;
    const stories = await storyMatcherInSlices(shown, { leadRank: outletRank([...main]) });
    this.matched = { ...known, stories };
    return stories;
  }
}
