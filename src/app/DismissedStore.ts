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
 * Stories the user dismissed ("Not interested"), so they stay away: in the other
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

  async add(url: string, now = Date.now()): Promise<void> {
    const run = this.chain.then(async () => {
      const kept = (await this.entries(now)).filter((e) => e.url !== url);
      kept.push({ url, at: now });
      kept.splice(0, Math.max(0, kept.length - getConfig().cache.dismissedMax));
      await this.storage.set("CACHE", KEY, kept, REVISION);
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
