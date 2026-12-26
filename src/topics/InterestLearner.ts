import type { InterestChange, TopicStore } from "./TopicStore.js";
import type { CooccurrenceStore } from "./CooccurrenceStore.js";
import type { TopicId } from "../domain/taxonomy.js";
import { TopicHierarchy } from "./TopicHierarchy.js";
import { topicLabel } from "./TagNormalizer.js";
import { getConfig } from "../config/Config.js";
import { createLogger } from "../util/log.js";

const log = createLogger("interest");

/** What one interaction changed, to take it back with `undo`. */
export type LearnedStep = readonly InterestChange[];

/**
 * Turns user actions into per-topic affinity nudges (docs/SCORING.md §5) — the
 * behavioural-learning seam the README/ROADMAP reserve. Affinity `a ∈ [−1,1]`
 * (0 neutral) is updated by a **breadth-scaled proportional approach**:
 *
 *   g(t)     = R0 / (R0 + df(t)/N)              // niche → ~1, broad → ~0
 *   open     : a ← a + α·g·(1 − a)              // approach +1
 *   dismiss  : a ← a − ρ·g·(a + 1)              // approach −1
 *
 * Two properties fall out for free. The *proportional* form keeps `a` inside
 * `[−1,1]` with no clamps and shrinks each step near the extremes, so one
 * dismiss can't lurch straight to a hide. The `df/N` **breadth fraction** (not
 * the raw count) makes a broad root move slowly and a niche tag move freely,
 * *without* ossifying as the corpus grows — the fix for the "one dismiss
 * collapses politics" bug that lives in the learning rate, not the ranking.
 *
 * Topics the user **locked** are left untouched. All of an item's nudges commit
 * through a single batched `TopicStore` write, not one round-trip per topic.
 *
 * **Ids of today.** A story on the page may have been tagged before the dictionary
 * knew a word, and names the topic the old way. It is learned under its present id
 * (`current`), so that the next rebuild of the tree has nothing to rename and
 * `undo` finds what it changed.
 */
export class InterestLearner {
  constructor(
    private readonly topics: TopicStore,
    private readonly cooccurrence: CooccurrenceStore,
  ) {}

  /** Positive reinforcement on open: nudge each of the item's topics toward +1. */
  async reinforce(topics: TopicId[]): Promise<LearnedStep> {
    return this.learn(topics, +1);
  }

  /** "More like this": the user said so, which counts for `EXPLICIT_FACTOR` opens. */
  async wantMore(topics: TopicId[]): Promise<LearnedStep> {
    return this.learn(topics, +1, getConfig().learning.EXPLICIT_FACTOR);
  }

  /** "Less like this": nudge every involved topic toward −1. */
  async devalue(topics: TopicId[]): Promise<LearnedStep> {
    return this.learn(topics, -1);
  }

  /**
   * Take a step back: the affinities are what they were before it. That holds too
   * when a new version of the dictionary has renamed a topic since — unless it made
   * one of two topics: which of the two feelings survived can't be told, so then an
   * affinity that isn't the step's own result is left alone.
   */
  async undo(step: LearnedStep): Promise<void> {
    if (step.length === 0) return;
    const tree = await this.topics.getTree();
    if (step.every(({ id }) => tree[id])) return this.topics.revertInterests(step);
    const linker = await this.hierarchy().linker();
    await this.topics.revertInterests(
      step.map((change) => {
        const id = tree[change.id] ? change.id : linker.relink(change.id);
        return id === change.id ? change : { ...change, id, renamed: true };
      }),
    );
  }

  /** The topic a step moved most — the most specific one, by how learning goes — by name; null if that is none to say aloud. */
  mainTopic(step: LearnedStep): string | null {
    const moved = ({ before, after }: InterestChange): number => Math.abs(after - (before ?? 0));
    const [first] = [...step].sort((a, b) => moved(b) - moved(a));
    if (!first) return null;
    const name = topicLabel(first.id);
    return name.length <= getConfig().ui.story.topicMaxChars && /^\p{L}/u.test(name) ? name : null;
  }

  private async learn(topics: TopicId[], dir: 1 | -1, strength = 1): Promise<LearnedStep> {
    if (!topics.some(Boolean)) return [];
    const { CLICK_STEP: alpha, DISMISS_DECAY: rho, R0, CREDIT_SPLIT } = getConfig().learning;
    const { n, df } = await this.cooccurrence.snapshot();
    const ids = await this.current([...new Set(topics.filter(Boolean))], df);
    const total = Math.max(n, 1);
    // Split the interaction's credit across the item's topics: one click on a
    // page that emits a dozen keywords must not mint a dozen full-strength
    // affinities (that is what let incidental keywords dominate the boost).
    const split = Math.pow(ids.length, -CREDIT_SPLIT);
    return this.topics.updateInterests(ids, (a, id) => {
      const g = R0 / (R0 + (df[id] ?? 0) / total); // breadth-confidence
      const step = g * split * strength;
      const next = dir > 0 ? a + Math.min(1, alpha * step) * (1 - a) : a - rho * step * (a + 1);
      log.debug("affinity nudged", { topic: id, from: a, to: next, g, split });
      return next;
    });
  }

  /**
   * The topics' present ids. What a run of the pipeline tagged is counted under
   * them, so the dictionary is needed only for a story from before — a click on any
   * other must not wait for it.
   */
  private async current(ids: TopicId[], df: Readonly<Record<TopicId, number>>): Promise<TopicId[]> {
    if (ids.every((id) => Object.hasOwn(df, id))) return ids;
    const hierarchy = this.hierarchy();
    const linker = await hierarchy.linker();
    const kept = ids.filter((id) => Object.hasOwn(df, id) || linker.isTopic(id)); // "news" once was one
    const now = kept.map((id) => (Object.hasOwn(df, id) ? id : linker.relink(id)));
    const tree = await this.topics.getTree();
    // What was felt about the topic so far may still be under the old id as well.
    if (now.some((id, i) => id !== kept[i] && tree[kept[i]!])) await hierarchy.recompute();
    return [...new Set(now)];
  }

  private hierarchy(): TopicHierarchy {
    return new TopicHierarchy(this.topics, this.cooccurrence, getConfig().topics);
  }
}
