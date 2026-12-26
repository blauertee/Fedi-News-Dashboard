import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import type { NewsItem } from "../domain/models.js";
import { cachedOutlets } from "../discovery/WikidataClient.js";
import { SatireSources } from "../app/OutletListStore.js";
import { normalizeOutletId } from "../pipeline/outletIdentity.js";
import { dayOf } from "./evidence.js";
import { rubricsOf } from "./specificity.js";
import { getConfig } from "../config/Config.js";

const KEY = "hashtagPool";
/** Bump when the PoolFacts shape changes (see AGENTS.md). */
const REVISION = 1;
const DAY_MS = 24 * 60 * 60 * 1000;

/** What the user's own sources have shown about themselves. */
export interface PoolFacts {
  /** URL section name -> outlets that use it. */
  rubrics: Record<string, string[]>;
  /** Domain -> days on which a followed account had a story from it when it was looked at. */
  outlets: Record<string, number>;
  /** The day of the last look (`evidence.dayOf`). */
  day?: number;
  /** Stories of the last 24 hours at the last look. */
  perDay: number;
}

/**
 * Facts about the pool that need more than one day's look: how outlets divide up
 * their sites, which outlets the followed accounts bring, how much there is a
 * day. Learned from the pool once per evaluation (CACHE: recomputable). Stories
 * that came in through a hashtag never count — the app must not learn to trust
 * an outlet from what it let in itself.
 */
export class PoolMemory {
  constructor(private readonly storage: StorageFacade) {}

  async load(): Promise<PoolFacts> {
    return (await this.storage.get<PoolFacts>("CACHE", KEY, REVISION)) ?? { rubrics: {}, outlets: {}, perDay: 0 };
  }

  async learn(items: readonly NewsItem[], now: number): Promise<PoolFacts> {
    const { specificity, gate } = getConfig().hashtagFollow;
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
    const outlets = new Map(Object.entries(facts.outlets));
    const day = dayOf(now);
    // Looked at again on the same day (a failed evaluation is repeated): new ones only.
    const again = facts.day === day;
    for (const domain of new Set(own.map((i) => i.outletDomain))) {
      if (!again || !outlets.has(domain)) outlets.set(domain, (outlets.get(domain) ?? 0) + 1);
    }
    const next: PoolFacts = {
      rubrics: top(rubrics, specificity.maxRubrics, (o) => o.length),
      outlets: top(outlets, gate.maxOutlets, (n) => n),
      day,
      perDay: own.filter((i) => now - Date.parse(i.sourcePostCreatedAt) < DAY_MS).length,
    };
    await this.storage.set("CACHE", KEY, next, REVISION);
    return next;
  }
}

/**
 * The outlets whose stories may come in through a hashtag, as outlet ids
 * (`pipeline/outletIdentity`). The app has no list of its own: they are the ones
 * the user's followed accounts bring anyway, on `minDaysForOutlet` days at least —
 * and, if "Find news sources" was ever opened, the outlets found there, from what
 * is stored. Nothing is asked for. Satire never counts.
 */
export async function recognisedOutlets(storage: StorageFacade, facts: PoolFacts, languages: ReadonlySet<string>): Promise<ReadonlySet<string>> {
  const { minDaysForOutlet } = getConfig().hashtagFollow.gate;
  const found = Object.entries(facts.outlets).filter(([, days]) => days >= minDaysForOutlet).map(([domain]) => domain);
  for (const language of languages) {
    for (const o of await cachedOutlets(storage, language)) {
      if (o.kind === "outlet" && !o.satire && o.website) found.push(o.website);
    }
  }
  const satire = await new SatireSources(storage).ids();
  return new Set(found.flatMap((id) => normalizeOutletId(id) ?? []).filter((id) => !satire.has(id)));
}

/** The `max` heaviest entries as a record. */
function top<T>(entries: Map<string, T>, max: number, weight: (v: T) => number): Record<string, T> {
  return Object.fromEntries([...entries].sort((a, b) => weight(b[1]) - weight(a[1])).slice(0, max));
}
