import type { TopicId } from "../domain/taxonomy.js";
import type { TopicInfo } from "./TopicCatalog.js";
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
  /** Other names it is found by: "KI", "AI". */
  aliases: readonly string[];
}

/** The topics (`TopicCatalog.list`), the strongest feelings first, then the most frequent. */
export function interestRows(topics: readonly TopicInfo[]): InterestRow[] {
  const { neutral } = getConfig().ui.interests;
  const strength = (t: TopicInfo): number => Math.abs(t.interest - neutral);
  return [...topics]
    .sort((a, b) => strength(b) - strength(a) || b.stories - a.stories || a.label.localeCompare(b.label))
    .map(({ id, label, interest, locked, aliases }) => ({
      id,
      label,
      level: levelOf(interest),
      chosen: locked,
      learned: !locked && interest !== neutral,
      aliases,
    }));
}

/** Whether a topic is what somebody types in: part of its name, or of another name it goes by. */
export function isFoundBy(row: InterestRow, query: string): boolean {
  const wanted = query.trim().toLocaleLowerCase();
  return [row.label, ...row.aliases].some((name) => name.toLocaleLowerCase().includes(wanted));
}

/** Index of the level nearest to an affinity. */
export function levelOf(interest: number): number {
  const { levels } = getConfig().ui.interests;
  return levels.reduce((best, v, i) => (Math.abs(v - interest) < Math.abs(levels[best]! - interest) ? i : best), 0);
}
