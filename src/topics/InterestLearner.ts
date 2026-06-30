import type { TopicStore } from "./TopicStore.js";
import type { TopicId } from "../domain/taxonomy.js";
import { getConfig } from "../config/Config.js";
import { createLogger } from "../util/log.js";

const log = createLogger("interest");

/**
 * Turns user actions into per-topic interest nudges — the behavioural-learning
 * seam the README/ROADMAP reserve ("Behavioral signals → learned topic scores").
 *
 * It deliberately stays a *flat step* on the raw `interest` value: the
 * `TopicScorer` already weights every topic by `idf(t) = log(N / df(t))` and
 * measures it relative to its parent, so a fixed +/- nudge automatically counts
 * a click on a niche topic (`socialDemocrats`) for far more than one on a broad
 * topic (`politics`). No idf math is duplicated here.
 *
 * Interest shares the manual-slider scale, so learned and hand-set priorities
 * clamp to the same `[priorityMin, priorityMax]` bounds. Writes go through the
 * already-serialized `TopicStore`, so concurrent enrichment/learning don't race.
 */
export class InterestLearner {
  constructor(private readonly topics: TopicStore) {}

  /** Positive reinforcement: bump each of an opened item's topics by CLICK_STEP. */
  async reinforce(topics: TopicId[]): Promise<void> {
    await this.nudgeEach(topics, getConfig().learning.CLICK_STEP);
  }

  /** "Not interested" on the whole tile: devalue every involved topic a lot. */
  async devalue(topics: TopicId[]): Promise<void> {
    await this.nudgeEach(topics, getConfig().learning.NOT_INTERESTED_STEP);
  }

  /** "Not interested" in one specific topic from the dropdown. */
  async devalueOne(topic: TopicId): Promise<void> {
    await this.nudgeEach([topic], getConfig().learning.NOT_INTERESTED_STEP);
  }

  private async nudgeEach(topics: TopicId[], delta: number): Promise<void> {
    const { priorityMin, priorityMax } = getConfig().ui.interests;
    for (const id of new Set(topics.filter(Boolean))) {
      const current = await this.topics.getInterest(id);
      const next = clamp(current + delta, priorityMin, priorityMax);
      if (next === current) continue;
      await this.topics.setInterest(id, next);
      log.debug("interest nudged", { topic: id, from: current, to: next });
    }
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
