import type { TopicId, TopicTree } from "../domain/taxonomy.js";
import { getConfig } from "../config/Config.js";

/** A topic as the Interests dialog lists it. */
export interface InterestRow {
  id: TopicId;
  label: string;
  /** Index into `ui.interests.levels`, low → high. */
  level: number;
  /** The user has set it, so learning leaves it alone. */
  chosen: boolean;
  /** Its level comes from what the user opened and sent away. */
  learned: boolean;
}

/** Every topic, the strongest feelings first, then the most frequent. */
export function interestRows(tree: TopicTree): InterestRow[] {
  const { neutral } = getConfig().ui.interests;
  const strength = (id: TopicId): number => Math.abs(tree[id]!.interest - neutral);
  return Object.keys(tree)
    .sort((a, b) => strength(b) - strength(a) || tree[b]!.df - tree[a]!.df || tree[a]!.label.localeCompare(tree[b]!.label))
    .map((id) => {
      const { label, interest, locked } = tree[id]!;
      return { id, label, level: levelOf(interest), chosen: locked, learned: !locked && interest !== neutral };
    });
}

/** Index of the level nearest to an affinity. */
export function levelOf(interest: number): number {
  const { levels } = getConfig().ui.interests;
  return levels.reduce((best, v, i) => (Math.abs(v - interest) < Math.abs(levels[best]! - interest) ? i : best), 0);
}
