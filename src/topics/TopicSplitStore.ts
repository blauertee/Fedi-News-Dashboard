import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import type { TopicId } from "../domain/taxonomy.js";
import { TOPIC_SPLITS } from "../platform/storage/keys.js";
import { foldKey, tagText, unwrap } from "./tagText.js";

/** Spellings the user said mean something else: spelling key → the topics it is kept out of. */
export type TopicSplits = Record<string, TopicId[]>;

/**
 * "These are not the same" (docs/TOPICS.md §4): the user's corrections to what
 * the dictionary takes for one topic. PROFILE, so they travel with the settings
 * file; `TopicLinker` obeys them from the next story on.
 */
export class TopicSplitStore {
  constructor(private readonly storage: StorageFacade) {}

  async all(): Promise<TopicSplits> {
    return (await this.storage.get<TopicSplits>("PROFILE", TOPIC_SPLITS.key, TOPIC_SPLITS.rev)) ?? {};
  }

  /** Keep `spelling` out of the topic `id`. */
  async add(id: TopicId, spelling: string): Promise<void> {
    await this.change(spelling, (from) => [...new Set([...from, id])].sort());
  }

  /** Let it back in. */
  async remove(id: TopicId, spelling: string): Promise<void> {
    await this.change(spelling, (from) => from.filter((t) => t !== id));
  }

  private async change(spelling: string, next: (from: TopicId[]) => TopicId[]): Promise<void> {
    const key = foldKey(unwrap(tagText(spelling)));
    if (!key || key in Object.prototype) return;
    const splits = await this.all();
    const ids = next(splits[key] ?? []);
    if (ids.length > 0) splits[key] = ids;
    else delete splits[key];
    await this.storage.set("PROFILE", TOPIC_SPLITS.key, splits, TOPIC_SPLITS.rev);
  }
}
