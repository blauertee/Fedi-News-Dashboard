import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import { NOT_SATIRE, PRIMARY_SOURCES, REGIONAL_OUTLETS, SATIRE_SOURCES } from "../platform/storage/keys.js";
import { cachedOutlets } from "../discovery/WikidataClient.js";
import { normalizeOutletId } from "../pipeline/outletIdentity.js";
import { fitsAddress } from "../pipeline/outletName.js";
import { shippedSatire } from "../sources/satireData.js";
import { domainOf } from "../util/url.js";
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

/** Outlets marked as from the user's region: their local stories, and those without a section, are `region` once one is set (`app/HomeDesk`). */
export const regionalOutlets = (storage: StorageFacade): OutletListStore => new OutletListStore(storage, REGIONAL_OUTLETS);

/**
 * Outlets known to publish satire: by the data the app is shipped with (`sources/satireData`, from
 * Wikidata), by the catalogue Discover has stored (the same, more recent), or because they were marked in the
 * settings or recognised when they were followed. A satire headline taken for news is the worst mistake
 * the front page can make. Whatever says so, somebody who says "no satire" is right. (A page that
 * says it itself: `StoryFlagger`.)
 */
export class SatireSources {
  /** What was marked, and what Discover added. */
  readonly marked: OutletListStore;
  /** What was said to be none. */
  readonly exempt: OutletListStore;
  private said: Promise<void> = Promise.resolve();

  constructor(private readonly storage: StorageFacade) {
    this.marked = new OutletListStore(storage, SATIRE_SOURCES);
    this.exempt = new OutletListStore(storage, NOT_SATIRE);
  }

  /** The user's word on some outlets, one after the other: the last one holds. */
  say(satire: readonly string[], none: readonly string[]): Promise<void> {
    const run = this.said.then(async () => {
      await this.exempt.remove(...satire);
      await this.marked.add(...satire);
      await this.marked.remove(...none);
      await this.exempt.add(...none);
    });
    this.said = run.catch(() => undefined);
    return run;
  }

  /** Remember outlets as satire (Discover's label). Returns the ids that were refused. */
  add(...raw: string[]): Promise<string[]> {
    return this.marked.add(...raw);
  }

  /** What the stored catalogue says: the account, and its website if that bears its name — a satire show's is its broadcaster's. */
  private async catalogued(): Promise<Set<string>> {
    const satire = (await cachedOutlets(this.storage)).filter((o) => o.satire);
    return new Set(satire.flatMap((o) => {
      const site = o.website ? domainOf(o.website) : "";
      return [o.acct.toLowerCase(), ...(site && fitsAddress(o.name, site) ? [site] : [])];
    }));
  }

  /** Every known satire outlet, for `matchesOutlet` — but for what is exempt, which has to be asked first. */
  async ids(): Promise<Set<string>> {
    const [data, catalogue, marked, exempt] = await Promise.all([shippedSatire(), this.catalogued(), this.marked.list(), this.exempt.ids()]);
    return new Set([...data, ...catalogue, ...marked].filter((id) => !exempt.has(id)));
  }
}

/** The outlet lists a pipeline run needs, read once per run. */
export interface OutletLists {
  satire: ReadonlySet<string>;
  /** Goes before that, and before what a page says of itself. */
  notSatire: ReadonlySet<string>;
}

/** Read them from storage. */
export async function loadOutletLists(storage: StorageFacade): Promise<OutletLists> {
  const sources = new SatireSources(storage);
  const [satire, notSatire] = await Promise.all([sources.ids(), sources.exempt.ids()]);
  return { satire, notSatire };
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
