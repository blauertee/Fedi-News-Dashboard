import type { TopicStore } from "./TopicStore.js";
import type { TopicId } from "../domain/taxonomy.js";
import { getConfig } from "../config/Config.js";
import { createLogger } from "../util/log.js";

const log = createLogger("interest");

/**
 * Turns user actions into per-topic affinity nudges — the behavioural-learning
 * seam the README/ROADMAP reserve ("Behavioral signals → learned topic scores").
 *
 * Affinity `u` lives on a bounded 0..1 scale (0.5 neutral), so updates are
 * *approach-to-target* and can never leave the range or run away:
 *
 *   - open  (reinforce): `u ← u + α·(1 − u)` — step a fraction toward 1.
 *   - dismiss (devalue): `u ← u·(1 − ρ)`     — decay a fraction toward 0.
 *
 * `α` (small) makes one open nudge an item ≈1 rank; `ρ` (large) makes one
 * dismiss eject it. The `TopicScorer` applies idf weighting + a convex response,
 * so this stays a simple, transparent nudge. Topics the user **locked** are left
 * untouched. Writes go through the already-serialized `TopicStore`.
 */
export class InterestLearner {
  constructor(private readonly topics: TopicStore) {}

  /** Positive reinforcement on open: nudge each of the item's topics toward 1. */
  async reinforce(topics: TopicId[]): Promise<void> {
    const alpha = getConfig().learning.CLICK_STEP;
    await this.updateEach(topics, (u) => u + alpha * (1 - u));
  }

  /** "Not interested" on the whole tile: decay every involved topic toward 0. */
  async devalue(topics: TopicId[]): Promise<void> {
    const rho = getConfig().learning.DISMISS_DECAY;
    await this.updateEach(topics, (u) => u * (1 - rho));
  }

  /** "Not interested" in one specific topic from the dropdown. */
  async devalueOne(topic: TopicId): Promise<void> {
    await this.devalue([topic]);
  }

  private async updateEach(topics: TopicId[], step: (u: number) => number): Promise<void> {
    for (const id of new Set(topics.filter(Boolean))) {
      if (await this.topics.isLocked(id)) continue; // user pinned this topic
      const current = await this.topics.getInterest(id);
      const next = clamp01(step(current));
      if (next === current) continue;
      await this.topics.setInterest(id, next);
      log.debug("affinity nudged", { topic: id, from: current, to: next });
    }
  }
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}
