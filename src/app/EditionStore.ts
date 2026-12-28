import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import type { NewsItem } from "../domain/models.js";
import type { Daypart, Edition } from "../ui/editionLogic.js";
import type { EditionExplanation } from "../explain/record.js";
import { countOf, pageOf, titleOf, withoutRest, type EditionPage, type EditionRest } from "../ui/editionPage.js";
import { outletNames } from "../pipeline/outletName.js";
import { subjectNames } from "../topics/topicNames.js";
import { EDITION_LOCK } from "./RefreshProtocol.js";
import { LocalLockRunner, type LockRunner } from "../platform/sync/LockRunner.js";
import { getConfig } from "../config/Config.js";
import { attempt } from "../util/attempt.js";
import { createLogger } from "../util/log.js";

const log = createLogger("edition");

const EDITION_KEY = "edition";
/** Bump when the shape of `CurrentEdition` changes (see AGENTS.md). Rev 3: a video's `fallbacks`. Rev 4: the `topics` block, `viaTag`.
 *  Rev 5: composed of stories that say their language (the pool's rev 10): one from before can't be held against the languages chosen.
 *  Rev 6: each block's `lead`, and only stories that passed the gate (`sources/gate`; the pool's rev 11). Rev 7: `country`; the section `national`; `flags.form`.
 *  Rev 8: subjects as sections, `Story.section`, `names`. Rev 9: each block's `rest`. */
const EDITION_REVISION = 9;
const PAST_KEY = "pastEditions";
/** Bump when the shape of `EditionPage` changes. Rev 3: a video's `fallbacks`. Rev 4: the `topics` block, `viaTag`. Rev 5: each block's `lead`. Rev 6: `country`; the section `national`; `flags.form`. Rev 7: subjects as sections, `names`. Rev 8: each block's `rest`. */
const PAST_REVISION = 8;
/** What the sections of an edition have beyond their pages: a record for each edition kept, under its id. */
const REST_PREFIX = "editionRest:";
/** Bump when the shape of `EditionRest` changes — then the two above as well, or a page would count stories nobody finds. */
const REST_REVISION = 1;
/** How much of it was opened on this device, by edition and view: that stays open. */
const OPENED_KEY = "openedRests";
/** Rev 2: how many stories, no longer only that. */
const OPENED_REVISION = 2;
const LAST_SEEN_KEY = "lastSeenAt";
const LAST_SEEN_REVISION = 1;
const PLACE_KEY = "frontPagePlace";
/** Rev 2: `at`. Rev 3: `near`. */
const PLACE_REVISION = 3;
const BROKEN_KEY = "brokenPictures";
const BROKEN_REVISION = 1;
/** The edition (its id) that has said on this device that the region has too few stories: once is enough. */
const REGION_TOLD_KEY = "regionTold";
const REGION_TOLD_REVISION = 1;
/** true: the current edition no longer fits the settings (`outdate`). */
const OUTDATED_KEY = "editionOutdated";
const OUTDATED_REVISION = 1;
/** Explanations of the last few editions, newest first. Nothing reads or writes them while the switch is off (`ExplainSwitch`). */
const EXPLANATIONS_KEY = "editionExplanations";
/** Bump when the shape of `EditionExplanation` changes. New terms and checks in its lists don't change it. Rev 2: `lead`. Rev 3: `publishedAt`. Rev 4: the section `national`, `flags.form`, `regional`, a story's `sectionChecks`. Rev 5: subjects as sections. Rev 6: `regional.filedOnly`, a story's `subject` and place in the `rest`. Rev 7: `sectionBy: "words"`. Rev 8: `sectionBy: "local"`, the forms `plea` and `statement`. */
const EXPLANATIONS_REVISION = 8;

/** The current edition: what the composer decided, and the page drawn from it. */
export interface CurrentEdition {
  edition: Edition;
  page: EditionPage;
  /**
   * The very first edition, made before the pool reached back over the whole time
   * span: it is replaced as soon as that is done and nobody is looking.
   */
  provisional?: boolean;
}

/** A story, and how many pixels the page is scrolled past its beginning. */
export interface Near {
  url: string;
  off: number;
}

/** Where in an edition the user is: the view and how far down it. */
export interface Place {
  /** Edition id; a place in another edition means nothing. */
  edition: string;
  view: string;
  y: number;
  /** In a view with an opened rest, which is drawn bit by bit (`ui/SlicedList`): `y` holds only once it is all there, this from the start. */
  near?: Near;
  /** Views the user is through with, by their own word ("Next"). */
  done: string[];
  /** When (epoch ms). */
  at: number;
}

/** One line of the list of past editions. */
export interface PastEditionInfo {
  id: string;
  composedAt: number;
  daypart: Daypart;
  /** Its stories. */
  count: number;
  /** Its lead's title. */
  title: string;
}

/**
 * The current edition, the ones before it, and when and where the user was last
 * here — CACHE tier, shared by every tab (a logout drops it all). An edition is
 * stored with a copy of its stories (`ui/editionPage`), so opening the page
 * needs this one record and nothing from the pool. Past editions sit in a record
 * of their own that is only read when somebody asks for them, and so does what each edition's sections have beyond
 * the stories they show (`EditionRest`): several times as many. Changes take
 * `EDITION_LOCK`: only one tab makes the next edition.
 */
export class EditionStore {
  private lastSeenWrite = 0;

  constructor(
    private readonly storage: StorageFacade,
    private readonly locks: LockRunner = new LocalLockRunner(),
  ) {}

  /** The current edition, or null when none was composed yet. */
  async load(): Promise<CurrentEdition | null> {
    return this.storage.get<CurrentEdition>("CACHE", EDITION_KEY, EDITION_REVISION);
  }

  /**
   * Make `edition` the current one; the one before joins the past editions.
   * `pool` is what it was composed from — the page is copied from it now.
   */
  save(edition: Edition, pool: readonly NewsItem[]): Promise<CurrentEdition> {
    return this.exclusively(() => this.put(edition, pool, false));
  }

  /**
   * Let `make` compose what follows the edition `after` (its id; null: none) and
   * store it. If another tab was quicker, its edition is returned instead and
   * nothing is made. Null when `make` has none — then an outdated edition is gone, too.
   */
  next(
    after: string | null,
    make: () => Promise<{ edition: Edition; pool: readonly NewsItem[]; provisional: boolean; explanation?: EditionExplanation } | null>,
  ): Promise<CurrentEdition | null> {
    return this.exclusively(async () => {
      const [stored, outdated] = await Promise.all([this.load(), this.isOutdated()]);
      if (stored && stored.edition.id !== after && !outdated) return stored;
      const made = await make();
      if (made) {
        const current = await this.put(made.edition, made.pool, made.provisional);
        if (made.explanation) await attempt("store the explanation", this.keepExplanation(made.explanation));
        return current;
      }
      if (outdated) await this.retire(stored);
      return null;
    });
  }

  /**
   * The settings changed so that the current edition shows what it no longer may: a new one
   * has to take its place the next time a page is opened or asks (`next`), whether or
   * not there is any news. Past editions stay as they are.
   */
  async outdate(): Promise<void> {
    await this.storage.set("CACHE", OUTDATED_KEY, true, OUTDATED_REVISION);
  }

  async isOutdated(): Promise<boolean> {
    return (await this.storage.get<boolean>("CACHE", OUTDATED_KEY, OUTDATED_REVISION)) === true;
  }

  /** No edition takes its place: it is a past one now. */
  private async retire(current: CurrentEdition | null): Promise<void> {
    await this.shelve(current);
    await this.tidy(null);
    await this.storage.delete("CACHE", EDITION_KEY);
    await this.storage.delete("CACHE", OUTDATED_KEY);
  }

  private async put(edition: Edition, pool: readonly NewsItem[], provisional: boolean): Promise<CurrentEdition> {
    const names = await attempt("name the sections", subjectNames(this.storage));
    const { page, rest } = pageOf(edition, pool, outletNames(pool), names);
    const isKept = await attempt("store the rest of the edition", this.keepRest(edition.id, rest));
    const current: CurrentEdition = {
      edition: { ...edition, blocks: edition.blocks.map((b) => ({ ...b, rest: [] })) }, // the composer doesn't ask for it again
      page: isKept ? page : withoutRest(page),
      ...(provisional ? { provisional } : {}),
    };
    // A full disk is no reason to show nothing: this tab has its edition, the next one makes its own.
    await attempt("store the edition", this.keep(current));
    return current;
  }

  private async keep(current: CurrentEdition): Promise<void> {
    const { id } = current.edition;
    const before = await this.load();
    await this.storage.set("CACHE", EDITION_KEY, current, EDITION_REVISION);
    await this.storage.delete("CACHE", OUTDATED_KEY);
    if (before?.edition.id !== id) await this.shelve(before);
    await this.tidy(id);
    log.debug("edition saved", { id, provisional: current.provisional === true });
  }

  /** Put `before` with the past editions — unless it was to be replaced, or never had a story: that is nothing to go back to. */
  private async shelve(before: CurrentEdition | null): Promise<void> {
    if (!before || before.provisional || before.page.blocks.length === 0) return;
    const kept = [before.page, ...(await this.past()).filter((e) => e.id !== before.page.id)];
    await this.storage.set("CACHE", PAST_KEY, kept.slice(0, getConfig().ui.edition.history.max), PAST_REVISION);
  }

  private async keepRest(id: string, rest: EditionRest): Promise<true> {
    if (Object.keys(rest).length > 0) await this.storage.set("CACHE", REST_PREFIX + id, rest, REST_REVISION);
    return true;
  }

  /** Forget the rest of editions nobody can look at any more, and what was open in them. */
  private async tidy(current: string | null): Promise<void> {
    const kept = new Set([current, ...(await this.past()).map((e) => e.id)]);
    const rests = (await this.storage.list("CACHE", REST_PREFIX)).filter((key) => key.startsWith(REST_PREFIX));
    for (const key of rests) if (!kept.has(key.slice(REST_PREFIX.length))) await this.storage.delete("CACHE", key);
    const opened = await this.opened();
    const left = Object.entries(opened).filter(([id]) => kept.has(id));
    if (left.length < Object.keys(opened).length) await this.storage.set("CACHE", OPENED_KEY, Object.fromEntries(left), OPENED_REVISION);
  }

  /** What the sections of edition `id` have beyond the stories they show; null: nothing, or it isn't kept. */
  async loadRest(id: string): Promise<EditionRest | null> {
    return this.storage.get<EditionRest>("CACHE", REST_PREFIX + id, REST_REVISION);
  }

  private async opened(): Promise<Record<string, Record<string, number>>> {
    return (await this.storage.get<Record<string, Record<string, number>>>("CACHE", OPENED_KEY, OPENED_REVISION)) ?? {};
  }

  /** How many stories of the rest were opened on this device in which view of edition `id`. */
  async loadOpened(id: string): Promise<Record<string, number>> {
    return (await this.opened())[id] ?? {};
  }

  /** The first `count` are open in `view`; never fewer than another tab has opened. */
  async saveOpened(id: string, view: string, count: number): Promise<void> {
    const opened = await this.opened();
    const before = opened[id] ?? {};
    await this.storage.set("CACHE", OPENED_KEY, { ...opened, [id]: { ...before, [view]: Math.max(count, before[view] ?? 0) } }, OPENED_REVISION);
  }

  /** Keep it for as long as its edition can be looked at, and the last few of the others. */
  private async keepExplanation(explanation: EditionExplanation): Promise<void> {
    const kept = new Set((await this.past()).map((e) => e.id));
    const before = (await this.explanations()).filter((e) => e.id !== explanation.id && kept.has(e.id));
    await this.storage.set("CACHE", EXPLANATIONS_KEY, [explanation, ...before].slice(0, getConfig().explain.maxRecords), EXPLANATIONS_REVISION);
  }

  private async explanations(): Promise<EditionExplanation[]> {
    return (await this.storage.get<EditionExplanation[]>("CACHE", EXPLANATIONS_KEY, EXPLANATIONS_REVISION)) ?? [];
  }

  /** How edition `id` came about, or null: it was made with the switch off, or too long ago. */
  async loadExplanation(id: string): Promise<EditionExplanation | null> {
    return (await this.explanations()).find((e) => e.id === id) ?? null;
  }

  /** The switch was turned off. Waits for an edition being made: its explanation goes, too. */
  async clearExplanations(): Promise<void> {
    await this.exclusively(() => this.storage.delete("CACHE", EXPLANATIONS_KEY));
  }

  /** The editions before the current one, newest first. */
  async listPastEditions(): Promise<PastEditionInfo[]> {
    return (await this.past()).map((e) => ({
      id: e.id,
      composedAt: e.composedAt,
      daypart: e.daypart,
      count: countOf(e),
      title: titleOf(e),
    }));
  }

  /** A past edition's page, or null when it is no longer kept. */
  async loadPastEdition(id: string): Promise<EditionPage | null> {
    return (await this.past()).find((e) => e.id === id) ?? null;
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

  /** Where the user left edition `id`, for the next tab that opens it. */
  async loadPlace(id: string): Promise<Place | null> {
    const place = await this.storage.get<Place>("CACHE", PLACE_KEY, PLACE_REVISION);
    return place?.edition === id ? place : null;
  }

  async savePlace(place: Place): Promise<void> {
    await this.storage.set("CACHE", PLACE_KEY, place, PLACE_REVISION);
  }

  /** Stories of edition `id` whose picture couldn't be loaded: the next drawing does without from the start. */
  async loadBroken(id: string): Promise<string[]> {
    const broken = await this.storage.get<{ edition: string; urls: string[] }>("CACHE", BROKEN_KEY, BROKEN_REVISION);
    return broken?.edition === id ? broken.urls : [];
  }

  async saveBroken(id: string, urls: readonly string[]): Promise<void> {
    await this.storage.set("CACHE", BROKEN_KEY, { edition: id, urls }, BROKEN_REVISION);
  }

  /** Whether edition `id` has said on this device that there is no section for the region. */
  async isRegionTold(id: string): Promise<boolean> {
    return (await this.storage.get<string>("CACHE", REGION_TOLD_KEY, REGION_TOLD_REVISION)) === id;
  }

  async saveRegionTold(id: string): Promise<void> {
    await this.storage.set("CACHE", REGION_TOLD_KEY, id, REGION_TOLD_REVISION);
  }

  /** Forget the current and past editions (the pool is being rebuilt from another feed). */
  async clear(): Promise<void> {
    await this.exclusively(async () => {
      await this.storage.delete("CACHE", EDITION_KEY);
      await this.storage.delete("CACHE", PAST_KEY);
      await this.storage.delete("CACHE", PLACE_KEY);
      await this.storage.delete("CACHE", BROKEN_KEY);
      await this.storage.delete("CACHE", REGION_TOLD_KEY);
      await this.storage.delete("CACHE", OUTDATED_KEY);
      await this.storage.delete("CACHE", EXPLANATIONS_KEY);
      await this.tidy(null);
    });
  }

  private async past(): Promise<EditionPage[]> {
    return (await this.storage.get<EditionPage[]>("CACHE", PAST_KEY, PAST_REVISION)) ?? [];
  }

  private async exclusively<T>(fn: () => Promise<T>): Promise<T> {
    const result = await this.locks.run(EDITION_LOCK, fn);
    if (!result.acquired) throw new Error("edition lock not granted"); // it waits, so it always is
    return result.value;
  }
}
