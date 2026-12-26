import type { NewsItem, MastodonStatus } from "../domain/models.js";
import type { MastodonApi } from "../mastodon/MastodonApi.js";
import type { FeedRefresher } from "./FeedRefresher.js";
import { RequestBudget } from "./RequestBudget.js";
import { StatusListSource } from "../pipeline/stages/StatusListSource.js";
import { isGone, isRateLimited } from "../platform/net/NetErrors.js";
import { isOlderThan } from "../util/age.js";
import { getConfig } from "../config/Config.js";
import { createLogger } from "../util/log.js";
import { debug } from "../util/debug.js";

const log = createLogger("seed");

/**
 * Fills the pool from **newly followed** sources at once. Following an
 * account merges at most its earlier posts into the home timeline *behind* the
 * refresh's cursor (which only asks for newer ones), so a pool bootstrapped
 * from an empty account would stay empty until the outlets post again. This
 * fetches each new account's recent posts (`/api/v1/accounts/:id/statuses`)
 * and runs them through the normal pipeline — same filter, enrichment, topics
 * and ranking as the timeline.
 *
 * Bounded: at most `discovery.seed.maxAccounts` accounts and
 * `discovery.seed.requestBudget` requests per run; a rate limit ends the
 * fetching (what arrived is still used). What it couldn't fetch is returned in
 * `left`, to be asked for again later. A server that never had a follower of an
 * account may hold none of its posts yet: then its first story is its next one.
 * Posts older than `cache.maxItemAgeMs`
 * are skipped — the pool would prune them on its next refresh anyway. DOM-free.
 */
export class SourceSeeder {
  constructor(
    private readonly api: MastodonApi,
    private readonly refresher: FeedRefresher,
  ) {}

  /** New ranked items from `accountIds`' recent posts (URLs in `knownUrls` excluded). */
  async seed(accountIds: string[], knownUrls: Set<string>): Promise<{ items: NewsItem[]; left: string[] }> {
    const cfg = getConfig().discovery.seed;
    const budget = new RequestBudget(cfg.requestBudget);
    const unique = [...new Set(accountIds)];
    const ids = unique.slice(0, cfg.maxAccounts);
    const granted = ids.slice(0, budget.take(ids.length));
    const left = new Set(unique);
    const statuses: MastodonStatus[] = [];
    let limited = false;
    await Promise.all(
      granted.map(async (id) => {
        if (limited) return;
        try {
          statuses.push(...(await this.api.accountStatuses(id, cfg.statusesPerAccount)));
          left.delete(id);
        } catch (err) {
          if (isGone(err)) left.delete(id);
          if (isRateLimited(err)) limited = true;
          log.warn("couldn't fetch a new source's posts", { id, err: String(err) });
        }
      }),
    );
    const maxAge = getConfig().cache.maxItemAgeMs;
    const recent = statuses.filter((s) => !isOlderThan((s.reblog ?? s).createdAt, maxAge));
    const items: NewsItem[] = [];
    for await (const event of this.refresher.buildPipeline(new StatusListSource(this.api, recent)).run({ knownUrls })) {
      if (event.type === "settled" && event.item) items.push(event.item);
    }
    const summary = { accounts: granted.length, requests: budget.spent, statuses: statuses.length, recent: recent.length, items: items.length, left: left.size, limited };
    log.info("seeded the wall from new sources", summary);
    debug.sample("discover", { stage: "seed", ...summary });
    return { items, left: [...left] };
  }
}
