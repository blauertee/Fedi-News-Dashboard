import type { NetFacade } from "../../platform/net/NetFacade.js";
import type { StorageFacade } from "../../platform/storage/StorageFacade.js";
import type { DailyClipConfig } from "../../config/Config.js";
import { CLIP_OFF, type StartPagePrefs } from "../StartPagePrefs.js";
import type { DailyClipProvider } from "./DailyClipProvider.js";
import { clipsToOffer, type DailyClip, type FollowEvidence } from "./dailyClip.js";
import { DueCache } from "../DueCache.js";
import { fetchImageData } from "../imageData.js";
import { getConfig } from "../../config/Config.js";
import { createLogger } from "../../util/log.js";

const log = createLogger("daily-clip");

const CACHE_KEY = "dailyClip";
/** Bump when `DailyClip` (or the `VideoInfo` in it) or the cache entry changes shape. */
const CACHE_REV = 1;

/**
 * The pinned daily clip. Nothing is fetched until someone switches a clip on
 * (`choose`) — Settings suggests one when the outlet is evidently followed
 * (`offered`); the page itself never asks. Then its feed is read inside the refresh cycle when due, and the
 * page shows the cached edition (`current`) without a request, still included;
 * the video itself loads only when play is pressed.
 */
export class DailyClipService {
  private readonly cache: DueCache<DailyClip>;
  private readonly now: () => number;

  constructor(
    private readonly deps: {
      net: NetFacade;
      storage: StorageFacade;
      prefs: StartPagePrefs;
      provider: DailyClipProvider;
      now?: () => number;
    },
  ) {
    this.now = deps.now ?? Date.now;
    this.cache = new DueCache(deps.storage, CACHE_KEY, CACHE_REV, this.now);
  }

  /** Every clip that can be switched on in Settings. */
  options(): DailyClipConfig[] {
    return getConfig().startPage.dailyClip.clips;
  }

  /** Clips worth suggesting in Settings: the outlet is followed and nothing was decided yet. */
  async offered(evidence: FollowEvidence): Promise<DailyClipConfig[]> {
    return (await this.deps.prefs.dailyClip()) === null ? clipsToOffer(evidence) : [];
  }

  /** The clip that is switched on, or null. */
  async chosen(): Promise<DailyClipConfig | null> {
    const id = await this.deps.prefs.dailyClip();
    return this.options().find((c) => c.id === id) ?? null;
  }

  /**
   * Switch a clip on, fetching its latest edition right away, or, with null, off
   * for good. False if there is no edition to show yet; the refresh cycle keeps
   * trying.
   */
  async choose(id: string | null): Promise<boolean> {
    await this.deps.prefs.setDailyClip(id ?? CLIP_OFF);
    await this.cache.clear();
    return id !== null && this.refreshIfDue();
  }

  /** The edition to show now — from storage, never the network. Null: off, none yet, or too old to be news. */
  async current(): Promise<DailyClip | null> {
    const clip = await this.chosen();
    const cached = clip && (await this.cache.read(clip.id));
    if (!cached) return null;
    return this.now() - cached.value.publishedAt <= getConfig().startPage.dailyClip.maxAgeMs ? cached.value : null;
  }

  /** Read the chosen clip's feed if due. Never throws; true if there is an edition to show. */
  async refreshIfDue(signal?: AbortSignal): Promise<boolean> {
    const cfg = getConfig().startPage.dailyClip;
    const clip = await this.chosen();
    if (!clip || signal?.aborted) return false;
    if (!(await this.cache.isDue(clip.id, cfg.minRefreshMs, cfg.negativeCacheTtlMs))) return false;
    let edition: DailyClip | null = null;
    try {
      edition = await this.deps.provider.latest(clip);
      if (edition) edition = await this.withPoster(edition);
    } catch (err) {
      log.info("no clip this time", String(err));
    }
    // Switched off or to another clip while we asked.
    if (signal?.aborted || (await this.chosen())?.id !== clip.id) return false;
    if (edition) await this.cache.store(clip.id, edition);
    else await this.cache.storeFailure(clip.id);
    return edition !== null;
  }

  /** The still as data — taken over from the cache while the edition's still is the same. */
  private async withPoster(edition: DailyClip): Promise<DailyClip> {
    if (!edition.poster) return edition;
    const known = (await this.cache.read(edition.clipId))?.value;
    if (known?.posterData && known.poster === edition.poster) return { ...edition, posterData: known.posterData };
    const { maxPosterBytes: maxBytes, timeoutMs } = getConfig().startPage.dailyClip;
    return { ...edition, posterData: await fetchImageData(this.deps.net, edition.poster, { maxBytes, timeoutMs }) };
  }
}
