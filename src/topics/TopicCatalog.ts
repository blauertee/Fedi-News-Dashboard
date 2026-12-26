import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import type { TopicId } from "../domain/taxonomy.js";
import { isSeedRoot } from "../domain/taxonomy.js";
import { getConfig } from "../config/Config.js";
import type { TopicKind } from "./EntityIndex.js";
import { CooccurrenceStore } from "./CooccurrenceStore.js";
import { openTopicLinker } from "./TopicLinker.js";
import { TopicSplitStore, type TopicSplits } from "./TopicSplitStore.js";
import { TopicStore } from "./TopicStore.js";
import { foldKey } from "./tagText.js";
import { relatedTopics } from "./tagStatistics.js";
import { topicLabel } from "./topicNames.js";

/** Everything a list of interests can say about one topic. */
export interface TopicInfo {
  id: TopicId;
  /** Its name in the interface language. */
  label: string;
  /** What it is; null when nobody knows ("doppelhaushalt"). */
  kind: TopicKind | null;
  /** Its Wikidata item, or null. */
  qid: string | null;
  /** One of the fixed top-level categories. */
  root: boolean;
  /** The broader topic; hiding that hides this one too. */
  parent: { id: TopicId; label: string } | null;
  /** The other ways it was written lately, most frequent first: what was taken for the same topic. */
  aliases: string[];
  /** Topics that keep turning up with it, in several outlets. */
  related: { id: TopicId; label: string }[];
  /** Recent stories carrying it, and their share of all. */
  stories: number;
  share: number;
  /** −1 (hidden) … 0 … 1 (loved). */
  interest: number;
  /** Set by hand: learning leaves it alone. */
  locked: boolean;
}

/**
 * The topics as data, for whoever shows them (docs/TOPICS.md §4). Reads
 * storage and the packaged dictionary, never the network. Change an affinity or
 * a lock through `TopicStore`; what is wrongly one topic, through `separate`.
 */
export class TopicCatalog {
  private readonly splits: TopicSplitStore;

  constructor(
    private readonly storage: StorageFacade,
    private readonly topics: TopicStore = new TopicStore(storage),
    private readonly now: () => number = Date.now,
  ) {
    this.splits = new TopicSplitStore(storage);
  }

  /** Every current topic, the most used first. Roots nothing belongs to are left out. */
  async list(): Promise<TopicInfo[]> {
    const [tree, linker, data] = await Promise.all([
      this.topics.getTree(),
      openTopicLinker(this.storage, this.now),
      new CooccurrenceStore(this.storage, this.now).snapshot(),
    ]);
    const related = relatedTopics(data, new Set(Object.keys(tree)), getConfig().topics.statistics.related);
    const named = (id: TopicId): { id: TopicId; label: string } => ({ id, label: topicLabel(id) });
    return Object.values(tree)
      .filter((n) => n.df > 0 || n.children.length > 0 || n.locked || n.interest !== 0)
      .map((node): TopicInfo => {
        const entity = linker.entity(node.id);
        const own = foldKey(node.label);
        const aliases = Object.entries(data.spelled[node.id] ?? {}).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
        const seen = new Set([own]);
        return {
          ...named(node.id),
          kind: entity?.kind ?? null,
          qid: entity?.qid ?? null,
          root: isSeedRoot(node.id),
          parent: node.parents[0] ? named(node.parents[0]) : null,
          aliases: aliases.map(([s]) => s).filter((s) => !seen.has(foldKey(s)) && seen.add(foldKey(s))),
          related: (related.get(node.id) ?? []).map(named),
          stories: node.df,
          share: data.n > 0 ? Math.min(1, (data.df[node.id] ?? 0) / data.n) : 0,
          interest: node.interest,
          locked: node.locked,
        };
      })
      .sort((a, b) => b.stories - a.stories || (a.id < b.id ? -1 : 1));
  }

  /**
   * "These are not the same": from the next story on, `spelling` is a topic of
   * its own and no longer `id`. Stories already counted stay where they are and
   * fade. Undone by `rejoin`.
   */
  separate(id: TopicId, spelling: string): Promise<void> {
    return this.splits.add(id, spelling);
  }

  /** Take `separate` back. */
  rejoin(id: TopicId, spelling: string): Promise<void> {
    return this.splits.remove(id, spelling);
  }

  /** What has been separated: the spelling's key → the topics it was taken out of. */
  separated(): Promise<TopicSplits> {
    return this.splits.all();
  }
}
