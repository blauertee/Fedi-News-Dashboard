import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import type { LearnedStep } from "../topics/InterestLearner.js";
import { getConfig } from "../config/Config.js";

const KEY = "dismissed";
/** Bump when the Dismissed shape changes (see AGENTS.md). Rev 2: what the dismissal changed. */
const REVISION = 2;

/** A story the user sent away, by canonical URL. */
interface Dismissed {
  url: string;
  /** When (epoch ms). */
  at: number;
  /** What else the click changed, to take it back later: affinities, or a website hidden with it. */
  step?: LearnedStep;
  hid?: string;
}

/**
 * Stories the user dismissed ("Less like this"), so they stay away: in the other
 * open tabs, in the next tab (the start page is opened constantly), and when
 * somebody else shares the same article later. What the dismissal *taught* lives
 * in the topic tree; this list is only about the stories themselves, so it sits
 * in the CACHE tier and is bounded by `cache.dismissedKeepMs` / `dismissedMax`.
 */
export class DismissedStore {
  private chain: Promise<void> = Promise.resolve();

  constructor(private readonly storage: StorageFacade) {}

  /** The dismissed URLs still remembered. */
  async load(now = Date.now()): Promise<string[]> {
    return (await this.entries(now)).map((e) => e.url);
  }

  /** The entry of one story, or null. */
  async find(url: string, now = Date.now()): Promise<Pick<Dismissed, "step" | "hid"> | null> {
    return (await this.entries(now)).find((e) => e.url === url) ?? null;
  }

  /** Sent away twice (in two tabs, or again from a past edition) it is one entry: Undo takes both back. */
  add(url: string, now = Date.now(), changed: Pick<Dismissed, "step" | "hid"> = {}): Promise<void> {
    return this.change(now, (all) => {
      const before = all.find((e) => e.url === url);
      const step = both(before?.step, changed.step);
      const hid = changed.hid ?? before?.hid;
      const entry = { url, at: now, ...(step ? { step } : {}), ...(hid ? { hid } : {}) };
      return [...all.filter((e) => e.url !== url), entry].slice(-getConfig().cache.dismissedMax);
    });
  }

  /** The dismissal was undone. */
  remove(url: string, now = Date.now()): Promise<void> {
    return this.change(now, (all) => all.filter((e) => e.url !== url));
  }

  private async change(now: number, next: (entries: Dismissed[]) => Dismissed[]): Promise<void> {
    const run = this.chain.then(async () => {
      await this.storage.set("CACHE", KEY, next(await this.entries(now)), REVISION);
    });
    this.chain = run.catch(() => undefined);
    await run;
  }

  /** Oldest first, without the ones past `dismissedKeepMs`. */
  private async entries(now: number): Promise<Dismissed[]> {
    const all = (await this.storage.get<Dismissed[]>("CACHE", KEY, REVISION)) ?? [];
    return all.filter((e) => now - e.at < getConfig().cache.dismissedKeepMs);
  }
}

/** Two steps as one: from where the first began to where the second ended. */
function both(first: LearnedStep | undefined, second: LearnedStep | undefined): LearnedStep | undefined {
  if (!first || !second) return first ?? second;
  const later = new Map(second.map((c) => [c.id, c]));
  const began = new Set(first.map((c) => c.id));
  return [
    ...first.map((c) => ({ ...c, after: later.get(c.id)?.after ?? c.after })),
    ...second.filter((c) => !began.has(c.id)),
  ];
}
