import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import type { DataConsent } from "../platform/ext/DataConsent.js";
import type { NewsItem } from "../domain/models.js";
import type { EntityIndex } from "../topics/EntityIndex.js";
import { HOME_REGION } from "../platform/storage/keys.js";
import { DueCache } from "../startpage/DueCache.js";
import { openTopicLinker } from "../topics/TopicLinker.js";
import { inSlices, type Steps } from "../util/breath.js";
import { toAppError } from "../platform/net/NetErrors.js";
import { getConfig } from "../config/Config.js";
import { createLogger } from "../util/log.js";
import { isHomeRegion, type Gazetteer, type HomeRegion, type RegionMatch } from "./region.js";
import type { RegionFinder } from "./RegionFinder.js";
import type { GazetteerClient } from "./GazetteerClient.js";
import { nearMark, RegionPlaces } from "./regionMatcher.js";

const log = createLogger("region");

const CACHE_KEY = "regionPlaces";
/** Bump when `Gazetteer` or the cache entry changes shape. */
const CACHE_REV = 1;

/** The names of the region's places: here, being asked for in this tab, or still to come. */
export type PlacesState = "here" | "asking" | "missing";

/** Marks stories for one region and one state of its place names. */
export interface RegionMarker {
  stamp: string;
  /** Note what a story says of the region, in place. */
  mark(item: NewsItem): void;
}

/**
 * The user's region: none until the helper has typed a town and confirmed what was found
 * (`search`, `save`). Then the names of its places are fetched once and kept in CACHE; they are
 * fetched again only inside a refresh cycle, when they are missing — a settings file was
 * loaded, the service was busy — or old — and, like the weather, only with the browser's consent.
 * Without them the topic dictionary's towns still count.
 */
export class RegionService {
  private readonly cache: DueCache<Gazetteer>;
  /** Times it is asking for the places right now. */
  private asking = 0;

  constructor(
    private readonly deps: {
      storage: StorageFacade;
      consent: DataConsent;
      finder: RegionFinder;
      places: GazetteerClient;
      now?: () => number;
    },
  ) {
    this.cache = new DueCache(deps.storage, CACHE_KEY, CACHE_REV, deps.now ?? Date.now);
  }

  async region(): Promise<HomeRegion | null> {
    return loadRegion(this.deps.storage);
  }

  /**
   * Look a town up. Null if the person refused to let the add-on send it (Firefox asks the first
   * time; the same consent as the weather's). Straight from the click, as the browser's question needs it.
   */
  async search(query: string, language: string): Promise<RegionMatch[] | null> {
    const name = query.trim();
    if (name.length < getConfig().startPage.weather.minQueryChars) return [];
    // No await before the request (user-gesture rule).
    if (!(await this.deps.consent.request())) return null;
    return this.deps.finder.search(name, language);
  }

  /** A region is set, but not the consent to ask for its places: a loaded settings file brings only the former, and it can be withdrawn. */
  async needsConsent(): Promise<boolean> {
    return (await this.region()) !== null && !(await this.deps.consent.granted());
  }

  /** Ask for it again, straight from a click. True: given, and its places are being fetched if they are missing. */
  async allow(): Promise<boolean> {
    if (!(await this.deps.consent.request())) return false;
    await this.refreshIfDue();
    return true;
  }

  /** The helper confirmed a match: it holds from now on, in a moment. Its places are another matter (`fetchPlaces`). */
  async save({ place, name, country, id }: HomeRegion): Promise<void> {
    const before = await this.region();
    await this.deps.storage.set("PROFILE", HOME_REGION.key, { place, name, country, id } satisfies HomeRegion, HOME_REGION.rev);
    // Another village of the same region: its places are here already — or it is time to ask again, as this is a click.
    if (before?.id !== id || !(await this.cache.read(String(id)))) await this.cache.clear();
  }

  /** Null without a region. */
  async places(): Promise<PlacesState | null> {
    const region = await this.region();
    if (!region) return null;
    return (await this.cache.read(String(region.id))) ? "here" : this.asking > 0 ? "asking" : "missing";
  }

  /** The places of the region just saved, which may take minutes: nothing else should wait for it. False: they couldn't be fetched yet; the refresh cycle keeps trying. */
  async fetchPlaces({ id }: HomeRegion): Promise<boolean> {
    await this.refreshIfDue();
    return (await this.cache.read(String(id))) !== null;
  }

  /** No region any more; nothing about it is kept. */
  async clear(): Promise<void> {
    await this.deps.storage.delete("PROFILE", HOME_REGION.key);
    await this.cache.clear();
  }

  /** Fetch the region's places if one is set and they are due. Never throws; true if new ones were stored. */
  async refreshIfDue(signal?: AbortSignal): Promise<boolean> {
    this.asking++;
    try {
      return await this.fetchIfDue(signal);
    } finally {
      this.asking--;
    }
  }

  private async fetchIfDue(signal?: AbortSignal): Promise<boolean> {
    const { ttlMs, negativeTtlMs } = getConfig().region.gazetteer;
    const region = await this.region();
    if (!region || signal?.aborted || !(await this.deps.consent.granted())) return false;
    const subject = String(region.id);
    if (!(await this.cache.isDue(subject, ttlMs, negativeTtlMs))) return false;
    let found: Gazetteer | null = null;
    let reached = true;
    try {
      found = await this.deps.places.fetch(region.id, signal);
    } catch (err) {
      reached = toAppError(err).kind !== "network";
      log.warn("the region's places couldn't be fetched", String(err));
    }
    // Cleared or changed meanwhile: this answer is nobody's.
    if (signal?.aborted || (await this.region())?.id !== region.id) return false;
    if (found) await this.cache.store(subject, found);
    else if (reached) await this.cache.storeFailure(subject);
    return found !== null;
  }
}

/** The region the helper has set, from storage; null: none. */
export async function loadRegion(storage: StorageFacade): Promise<HomeRegion | null> {
  const v = await storage.get<unknown>("PROFILE", HOME_REGION.key, HOME_REGION.rev);
  return isHomeRegion(v) ? v : null;
}

/** What marks stories today: null without a region. From storage only; `dictionary` is asked for only with one. */
export async function openRegionMarker(storage: StorageFacade, dictionary: () => EntityIndex | Promise<EntityIndex>, wanted: (stamp: string) => boolean = () => true): Promise<RegionMarker | null> {
  const region = await loadRegion(storage);
  if (!region) return null;
  const cached = await new DueCache<Gazetteer>(storage, CACHE_KEY, CACHE_REV).read(String(region.id));
  const stamp = regionStamp(region, cached?.fetchedAt ?? 0);
  if (!wanted(stamp)) return null;
  // Without its places: at least the name the search gave it, and what the dictionary files below it.
  const index = await dictionary();
  const known = index.find(region.name, null);
  const data = cached?.value ?? { region: Number(known?.qid.slice(1) ?? 0), names: [[region.name, Number(known?.qid.slice(1) ?? 0), 0]] as Gazetteer["names"] };
  const places = new RegionPlaces(data, index);
  return { stamp, mark: (item) => void (item.near = nearMark(item, places, stamp)) };
}

/** Mark those of `items` that aren't yet, in place: after the region or its places have changed. Reads the dictionary only if there are any. */
export async function markStories(storage: StorageFacade, items: readonly NewsItem[]): Promise<void> {
  let old: NewsItem[] = [];
  const marker = await openRegionMarker(
    storage,
    async () => (await openTopicLinker(storage)).dictionary,
    (stamp) => (old = items.filter((i) => i.near?.stamp !== stamp)).length > 0,
  );
  if (!marker) return;
  await inSlices(marking(old, marker), getConfig().pipeline.language.sliceMs);
}

function* marking(items: readonly NewsItem[], marker: RegionMarker): Steps<void> {
  for (const item of items) {
    marker.mark(item);
    yield;
  }
}

function regionStamp({ id }: HomeRegion, fetchedAt: number): string {
  return `${id}@${fetchedAt}`;
}

/** Whether a story was marked for this region, whatever was known of its places then. */
export function isStampOf(stamp: string, { id }: HomeRegion): boolean {
  return stamp.startsWith(`${id}@`);
}
