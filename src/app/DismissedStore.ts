import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import { getConfig } from "../config/Config.js";

const KEY = "dismissed";
/** Bump when the Dismissed shape changes (see AGENTS.md). */
const REVISION = 1;

/** A story the user sent away, by canonical URL. */
interface Dismissed {
  url: string;
  /** When (epoch ms). */
  at: number;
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

  add(url: string, now = Date.now()): Promise<void> {
    return this.change(now, (others) => {
      const kept = [...others.filter((e) => e.url !== url), { url, at: now }];
      return kept.slice(-getConfig().cache.dismissedMax);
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
