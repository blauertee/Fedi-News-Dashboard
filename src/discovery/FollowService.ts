import type { MastodonApi } from "../mastodon/MastodonApi.js";

/**
 * Add = follow first, then add to the active list. Order matters: Mastodon only
 * lets you add accounts you already follow to a list (README "Source discovery"
 * step 6).
 */
export class FollowService {
  constructor(private readonly api: MastodonApi) {}

  async add(accountId: string, listId?: string): Promise<void> {
    await this.api.follow(accountId);
    if (listId) await this.api.addToList(listId, accountId);
  }
}
