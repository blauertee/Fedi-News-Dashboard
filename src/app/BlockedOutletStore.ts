import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import { createLogger } from "../util/log.js";
import { BLOCKED_OUTLETS } from "../platform/storage/keys.js";

/** Key + revision live in the shared registry (`platform/storage/keys.ts`). */
const { key: KEY, rev: REVISION } = BLOCKED_OUTLETS;

const log = createLogger("blocked-outlets");

/**
 * The set of news-outlet domains the user has blocked entirely. Lives in the
 * portable PROFILE tier, so a block is exported/imported with the profile and
 * (in the extension build) syncs across devices — it is a lasting preference,
 * not disposable cache. Persisted as a plain `string[]` of registrable-ish
 * domains as produced by `domainOf()`.
 *
 * Writes are serialized so concurrent block/unblock calls don't clobber each
 * other through read-modify-write races (the same pattern as `SettingsStore`/
 * `TopicStore`).
 */
export class BlockedOutletStore {
  private chain: Promise<void> = Promise.resolve();

  constructor(private readonly storage: StorageFacade) {}

  /** All blocked domains as a set (empty if nothing stored yet). */
  async getBlocked(): Promise<Set<string>> {
    return new Set((await this.storage.get<string[]>("PROFILE", KEY, REVISION)) ?? []);
  }

  async isBlocked(domain: string): Promise<boolean> {
    return (await this.getBlocked()).has(domain);
  }

  /** Add a domain to the blocklist (no-op if already blocked). */
  async block(domain: string): Promise<void> {
    if (!domain) return;
    await this.serialize(async () => {
      const blocked = await this.getBlocked();
      if (blocked.has(domain)) return;
      blocked.add(domain);
      await this.storage.set("PROFILE", KEY, [...blocked], REVISION);
      log.info("outlet blocked", { domain });
    });
  }

  /** Remove a domain from the blocklist (no-op if not present). */
  async unblock(domain: string): Promise<void> {
    if (!domain) return;
    await this.serialize(async () => {
      const blocked = await this.getBlocked();
      if (!blocked.delete(domain)) return;
      await this.storage.set("PROFILE", KEY, [...blocked], REVISION);
      log.info("outlet unblocked", { domain });
    });
  }

  private serialize<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
}
