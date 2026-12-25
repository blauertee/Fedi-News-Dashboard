import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import type { NewsItem, SectionId } from "../domain/models.js";
import type { BlockKind, Daypart, Edition } from "../ui/editionLogic.js";
import { getConfig } from "../config/Config.js";
import { createLogger } from "../util/log.js";

const log = createLogger("edition");

const EDITION_KEY = "edition";
/** Bump when the Edition shape changes (see AGENTS.md). */
const EDITION_REVISION = 1;
const PAST_KEY = "pastEditions";
/** Bump when the PastEdition shape changes. */
const PAST_REVISION = 1;
const LAST_SEEN_KEY = "lastSeenAt";
const LAST_SEEN_REVISION = 1;

/** What it takes to draw a story after the pool has dropped it. */
export interface StorySnapshot {
  url: string;
  title: string;
  outlet: string;
  imageUrl: string | null;
  section?: SectionId;
  /** The story is (or carries) a video. */
  video?: true;
}

/** An edition as it is remembered: its visible stories, block by block. */
export interface PastEdition {
  id: string;
  composedAt: number;
  daypart: Daypart;
  blocks: { kind: BlockKind; section?: SectionId; stories: StorySnapshot[] }[];
}

/** One line of the list of past editions. */
export interface PastEditionInfo {
  id: string;
  composedAt: number;
  daypart: Daypart;
  /** Remembered stories. */
  count: number;
  /** Its first story's title. */
  title: string;
}

/**
 * The current edition, the ones before it, and when the user was last here —
 * CACHE tier, shared by every tab (a logout drops it all). The current edition
 * holds addresses only; its stories are drawn from the item pool. Past ones
 * carry a small snapshot of each story instead, taken while the pool still had
 * them, and are bounded by `ui.edition.history`.
 */
export class EditionStore {
  private chain: Promise<void> = Promise.resolve();
  private lastSeenWrite = 0;

  constructor(
    private readonly storage: StorageFacade,
    /** The name an outlet is shown under. */
    private readonly outletName: (item: NewsItem) => string = (item) => item.outletDomain,
  ) {}

  /** The current edition, or null when none was composed yet. */
  async load(): Promise<Edition | null> {
    return this.storage.get<Edition>("CACHE", EDITION_KEY, EDITION_REVISION);
  }

  /**
   * Make `edition` the current one; the one before joins the past editions.
   * `pool` is what it was composed from — the snapshots are taken from it now.
   */
  async save(edition: Edition, pool: readonly NewsItem[]): Promise<void> {
    await this.serialize(async () => {
      const records = (await this.records()).filter((e) => e.id !== edition.id);
      const kept = [this.snapshot(edition, pool), ...records].slice(0, getConfig().ui.edition.history.max + 1);
      await this.storage.set("CACHE", PAST_KEY, kept, PAST_REVISION);
      await this.storage.set("CACHE", EDITION_KEY, edition, EDITION_REVISION);
      log.debug("edition saved", { id: edition.id, past: kept.length - 1 });
    });
  }

  /** The editions before the current one that had stories, newest first. */
  async listPastEditions(): Promise<PastEditionInfo[]> {
    const current = (await this.load())?.id;
    return (await this.records())
      .filter((e) => e.id !== current && e.blocks.length > 0)
      .map((e) => {
        const stories = e.blocks.flatMap((b) => b.stories);
        return {
          id: e.id,
          composedAt: e.composedAt,
          daypart: e.daypart,
          count: stories.length,
          title: stories[0]?.title ?? "",
        };
      });
  }

  /**
   * A remembered edition with its story snapshots, or null. Also answers for the
   * current edition: a stand-in for stories the pool dropped while it was shown.
   */
  async loadPastEdition(id: string): Promise<PastEdition | null> {
    return (await this.records()).find((e) => e.id === id) ?? null;
  }

  /** Last user input in any tab (epoch ms), or null if unknown. */
  async loadLastSeen(): Promise<number | null> {
    return this.storage.get<number>("CACHE", LAST_SEEN_KEY, LAST_SEEN_REVISION);
  }

  /**
   * Note that the user is here. Cheap enough for every input event: it writes at
   * most once per `lastSeenWriteMs`; `force` (the tab is being hidden) always does.
   */
  async touchLastSeen(now: number, force = false): Promise<void> {
    const elapsed = now - this.lastSeenWrite;
    // A negative gap is a corrected clock: write, or the wrong time would stay.
    if (!force && elapsed >= 0 && elapsed < getConfig().ui.edition.lastSeenWriteMs) return;
    this.lastSeenWrite = now;
    await this.storage.set("CACHE", LAST_SEEN_KEY, now, LAST_SEEN_REVISION);
  }

  /** Forget the current and past editions (the pool is being rebuilt from another feed). */
  async clear(): Promise<void> {
    await this.serialize(async () => {
      await this.storage.delete("CACHE", EDITION_KEY);
      await this.storage.delete("CACHE", PAST_KEY);
    });
  }

  /** Newest first, the current edition's own record included. */
  private async records(): Promise<PastEdition[]> {
    return (await this.storage.get<PastEdition[]>("CACHE", PAST_KEY, PAST_REVISION)) ?? [];
  }

  private snapshot(edition: Edition, pool: readonly NewsItem[]): PastEdition {
    const { maxStories, titleMaxChars, urlMaxChars } = getConfig().ui.edition.history;
    const items = new Map(pool.map((i) => [i.canonicalUrl, i]));
    let room = maxStories;
    const blocks = edition.blocks.map((block) => {
      const stories = block.stories
        .flatMap((s) => items.get(s.leadUrl) ?? [])
        .filter((i) => i.canonicalUrl.length <= urlMaxChars)
        .slice(0, room)
        .map((i): StorySnapshot => {
          const section = i.section ?? block.section;
          return {
            url: i.canonicalUrl,
            title: i.title.slice(0, titleMaxChars),
            outlet: this.outletName(i),
            imageUrl: i.imageUrl && i.imageUrl.length <= urlMaxChars ? i.imageUrl : null,
            ...(section ? { section } : {}),
            ...(i.kind === "video" || i.video ? { video: true as const } : {}),
          };
        });
      room -= stories.length;
      return { kind: block.kind, ...(block.section ? { section: block.section } : {}), stories };
    });
    return {
      id: edition.id,
      composedAt: edition.composedAt,
      daypart: edition.daypart,
      blocks: blocks.filter((b) => b.stories.length > 0),
    };
  }

  private serialize<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
}
