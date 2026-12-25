import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import { PRIMARY_SOURCES, REGIONAL_OUTLETS, SATIRE_SOURCES } from "../platform/storage/keys.js";
import { normalizeOutletId } from "../pipeline/outletIdentity.js";
import { getConfig } from "../config/Config.js";
import { createLogger } from "../util/log.js";

const log = createLogger("outlet-lists");

/**
 * A list of outlets the user (or whoever set the app up for them) chose, in the
 * portable PROFILE tier. Entries are outlet ids — an account address or a
 * website's domain, see `pipeline/outletIdentity` — kept in the order they were
 * added, which for the main sources is their order of preference. Whatever is
 * passed in is normalised and checked, so a list never holds anything
 * `matchesOutlet` couldn't match. Writes are serialized like in the other
 * stores.
 */
export class OutletListStore {
  private chain: Promise<void> = Promise.resolve();

  constructor(
    private readonly storage: StorageFacade,
    private readonly entry: { readonly key: string; readonly rev: number },
  ) {}

  /** The ids, in the order they were added. */
  async list(): Promise<string[]> {
    const stored = await this.storage.get<string[]>("PROFILE", this.entry.key, this.entry.rev);
    return isOutletIdList(stored) ? stored : [];
  }

  /** The same as a set, for `matchesOutlet`. */
  async ids(): Promise<Set<string>> {
    return new Set(await this.list());
  }

  /** Add outlets (addresses, profile or website URLs, domains). Returns the ids that are no such thing. */
  async add(...raw: string[]): Promise<string[]> {
    const { valid, refused } = split(raw);
    await this.change((list) => [...list, ...valid]);
    return refused;
  }

  async remove(...raw: string[]): Promise<void> {
    const drop = new Set(split(raw).valid);
    await this.change((list) => list.filter((id) => !drop.has(id)));
  }

  /** Set the whole list, order included. Returns the ids that were refused. */
  async replace(raw: string[]): Promise<string[]> {
    const { valid, refused } = split(raw);
    await this.change(() => valid);
    return refused;
  }

  private async change(next: (list: string[]) => string[]): Promise<void> {
    const run = this.chain.then(async () => {
      const before = await this.list();
      const after = [...new Set(next(before))].slice(0, getConfig().pipeline.outlets.maxListEntries);
      if (after.length === before.length && after.every((id, i) => id === before[i])) return;
      await this.storage.set("PROFILE", this.entry.key, after, this.entry.rev);
      log.info("outlet list changed", { list: this.entry.key, entries: after.length });
    });
    this.chain = run.catch(() => undefined);
    return run;
  }
}

/** A stored or imported value as an outlet list: normalised ids, no duplicates, within the cap. */
export function isOutletIdList(v: unknown): v is string[] {
  return (
    Array.isArray(v) &&
    v.length <= getConfig().pipeline.outlets.maxListEntries &&
    v.every((id) => typeof id === "string" && normalizeOutletId(id) === id) &&
    new Set(v).size === v.length
  );
}

/** The outlets the front page prefers for its lead story, most preferred first. */
export const primarySources = (storage: StorageFacade): OutletListStore => new OutletListStore(storage, PRIMARY_SOURCES);

/** Outlets marked as regional: their stories without a section of their own are `region`. */
export const regionalOutlets = (storage: StorageFacade): OutletListStore => new OutletListStore(storage, REGIONAL_OUTLETS);

/**
 * Outlets known to publish satire: the configured ones
 * (`pipeline.outlets.satire`) plus those Discover recognised as satire when they
 * were followed. The second part is in PROFILE rather than CACHE because it
 * can't be derived again without asking Wikidata, and a satire headline taken
 * for news is the worst mistake the front page can make.
 */
export class SatireSources {
  private readonly learned: OutletListStore;

  constructor(storage: StorageFacade) {
    this.learned = new OutletListStore(storage, SATIRE_SOURCES);
  }

  /** Remember outlets as satire (Discover's label). Returns the ids that were refused. */
  add(...raw: string[]): Promise<string[]> {
    return this.learned.add(...raw);
  }

  /** Every known satire outlet, for `matchesOutlet`. */
  async ids(): Promise<Set<string>> {
    return new Set([...getConfig().pipeline.outlets.satire, ...(await this.learned.list())]);
  }
}

/** The outlet lists a pipeline run needs, read once per run. */
export interface OutletLists {
  regional: ReadonlySet<string>;
  satire: ReadonlySet<string>;
}

/** Read both lists: the configured outlets plus the profile's. */
export async function loadOutletLists(storage: StorageFacade): Promise<OutletLists> {
  const [regional, satire] = await Promise.all([regionalOutlets(storage).list(), new SatireSources(storage).ids()]);
  return { regional: new Set([...getConfig().pipeline.outlets.regional, ...regional]), satire };
}

function split(raw: string[]): { valid: string[]; refused: string[] } {
  const valid: string[] = [];
  const refused: string[] = [];
  for (const r of raw) {
    const id = normalizeOutletId(r);
    if (id) valid.push(id);
    else refused.push(r);
  }
  return { valid, refused };
}
