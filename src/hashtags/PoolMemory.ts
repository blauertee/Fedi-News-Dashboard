import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import type { NewsItem } from "../domain/models.js";
import { rubricsOf } from "./specificity.js";
import { getConfig } from "../config/Config.js";

const KEY = "hashtagPool";
/** Bump when the PoolFacts shape changes (see AGENTS.md). Rev 2: which outlets are familiar is `sources/`' to know. */
const REVISION = 2;
const DAY_MS = 24 * 60 * 60 * 1000;

/** What the user's own sources have shown about themselves. */
export interface PoolFacts {
  /** URL section name -> outlets that use it. */
  rubrics: Record<string, string[]>;
  /** Stories of the last 24 hours at the last look. */
  perDay: number;
}

/**
 * Facts about the pool that need more than one day's look: how outlets divide up
 * their sites, how much there is a day. Learned from the pool once per evaluation
 * (CACHE: recomputable), never from stories that came in through a hashtag. Whose
 * stories may come in is not decided here but in `sources/`, for the whole page
 * (`app/loadStoryGate.recognisedOutlets`).
 */
export class PoolMemory {
  constructor(private readonly storage: StorageFacade) {}

  async load(): Promise<PoolFacts> {
    return (await this.storage.get<PoolFacts>("CACHE", KEY, REVISION)) ?? { rubrics: {}, perDay: 0 };
  }

  async learn(items: readonly NewsItem[], now: number): Promise<PoolFacts> {
    const { specificity } = getConfig().hashtagFollow;
    const facts = await this.load();
    const own = items.filter((i) => !i.viaTag);
    const rubrics = new Map(Object.entries(facts.rubrics));
    for (const item of own) {
      for (const name of rubricsOf(item.canonicalUrl)) {
        const outlets = rubrics.get(name) ?? [];
        if (!outlets.includes(item.outletDomain) && outlets.length < specificity.maxOutletsPerRubric) {
          rubrics.set(name, [...outlets, item.outletDomain]);
        }
      }
    }
    const next: PoolFacts = {
      rubrics: top(rubrics, specificity.maxRubrics, (o) => o.length),
      perDay: own.filter((i) => now - Date.parse(i.sourcePostCreatedAt) < DAY_MS).length,
    };
    await this.storage.set("CACHE", KEY, next, REVISION);
    return next;
  }
}

/** The `max` heaviest entries as a record. */
function top<T>(entries: Map<string, T>, max: number, weight: (v: T) => number): Record<string, T> {
  return Object.fromEntries([...entries].sort((a, b) => weight(b[1]) - weight(a[1])).slice(0, max));
}
