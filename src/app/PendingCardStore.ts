import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import { getConfig } from "../config/Config.js";

const KEY = "pendingCards";
/** Bump when the PendingCard shape changes (see AGENTS.md). */
const REVISION = 1;

/** A link post seen before Mastodon generated its preview card. */
export interface PendingCard {
  /** Status id (of the resolved original, as the timeline stage yields it). */
  id: string;
  /** When the post was created (epoch ms) — the age limit counts from here. */
  postedAt: number;
  /** Re-checks made so far without finding a card. */
  attempts: number;
}

/**
 * Remembers link posts that arrived without a preview card (Mastodon fetches
 * cards asynchronously), so a later refresh can re-fetch them and admit them
 * once the card exists. Without this, timeline deltas would drop such posts for
 * good — a delta never returns the same status again.
 *
 * Strictly bounded: only posts younger than `refresh.pendingCards.maxAgeMs` are
 * remembered, each is re-checked at most `maxAttempts` times, re-checks per tick
 * are capped by `maxPerTick` (and charged to the tick's request budget), and the
 * list holds at most `maxEntries` posts (oldest dropped first). An exhausted
 * entry stays as a tombstone until it ages out, so a full re-fetch that sees the
 * post again doesn't restart its attempts. CACHE tier — losing it only means a
 * few card-less posts are not retried.
 */
export class PendingCardStore {
  constructor(private readonly storage: StorageFacade) {}

  async load(): Promise<PendingCard[]> {
    return (await this.storage.get<PendingCard[]>("CACHE", KEY, REVISION)) ?? [];
  }

  /** Entries still worth a re-check (young enough, attempts left), least-tried then oldest first. */
  async due(now = Date.now()): Promise<PendingCard[]> {
    const { maxAttempts, maxAgeMs } = getConfig().refresh.pendingCards;
    return (await this.load())
      .filter((e) => e.attempts < maxAttempts && now - e.postedAt < maxAgeMs)
      .sort((a, b) => a.attempts - b.attempts || a.postedAt - b.postedAt);
  }

  /**
   * Apply one tick's outcome in a single write: `resolved` ids (card found, or
   * gone) are removed, `retried` ids get an attempt counted, `added` posts are
   * remembered (if new and young enough). Aged-out entries are dropped, and the
   * list is capped to `maxEntries`, keeping the newest posts.
   */
  async update(
    change: { added?: { id: string; postedAt: number }[]; retried?: string[]; resolved?: string[] },
    now = Date.now(),
  ): Promise<void> {
    const { maxAgeMs, maxEntries } = getConfig().refresh.pendingCards;
    const resolved = new Set(change.resolved ?? []);
    const retried = new Set(change.retried ?? []);
    const before = await this.load();
    if (before.length === 0 && !change.added?.length) return;
    const byId = new Map<string, PendingCard>();
    for (const e of before) byId.set(e.id, e);
    for (const { id, postedAt } of change.added ?? []) {
      if (!byId.has(id)) byId.set(id, { id, postedAt, attempts: 0 });
    }
    const next = [...byId.values()]
      .filter((e) => !resolved.has(e.id))
      .map((e) => (retried.has(e.id) ? { ...e, attempts: e.attempts + 1 } : e))
      .filter((e) => now - e.postedAt < maxAgeMs)
      .sort((a, b) => a.postedAt - b.postedAt);
    next.splice(0, Math.max(0, next.length - maxEntries));
    await this.storage.set("CACHE", KEY, next, REVISION);
  }
}
