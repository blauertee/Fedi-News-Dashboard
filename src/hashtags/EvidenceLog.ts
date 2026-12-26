import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import type { LockRunner } from "../platform/sync/LockRunner.js";
import type { TopicId } from "../domain/taxonomy.js";
import type { ShownStory, Zone } from "./evidence.js";
import { tagKey } from "./specificity.js";
import { topicsOf } from "./topicSource.js";
import { getConfig } from "../config/Config.js";
import { createLogger } from "../util/log.js";

const log = createLogger("hashtag-evidence");

const KEY = "hashtagEvidence";
/** Bump when the LoggedStory shape changes (see AGENTS.md). */
const REVISION = 1;
const LOCK = "fedi-news:hashtag-evidence";

/**
 * A story as it is kept: with its topics, not their hashtags. Which hashtag stands for
 * a topic is only worked out when the log is read (`topicSource`), as that can change.
 */
export type LoggedStory = Omit<ShownStory, "tags"> & { topics: TopicId[] };

/** What the log takes from a story on the page. */
export interface StoryFacts {
  url: string;
  topics: TopicId[];
  outletDomain: string;
  viaTag?: string;
}

/**
 * Which stories were really shown, and which of them were opened — what the
 * per-topic affinity can't say (it only moves on clicks, and one click looks the
 * same whether ten or a thousand stories on the subject were passed over).
 *
 * It is a reading diary, so it lives in CACHE: never in a saved profile file,
 * gone with the sign-out, bounded in time and number, and written only while the
 * feature is on. Stories are kept as hashes. It never leaves the device. Losing it
 * costs a few weeks of waiting, never a wrong follow.
 *
 * Changes are collected and written together (`flushMs`), under a lock so two
 * open tabs don't lose each other's.
 */
export class EvidenceLog {
  private pending = new Map<string, LoggedStory>();
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly storage: StorageFacade,
    private readonly locks: LockRunner,
    private readonly now: () => number = Date.now,
  ) {}

  async load(): Promise<LoggedStory[]> {
    const stored = (await this.storage.get<LoggedStory[]>("CACHE", KEY, REVISION)) ?? [];
    return merge(stored, this.pending);
  }

  /** The story was visible long enough, in this part of the page. */
  shown(story: StoryFacts, zone: Zone): void {
    this.note(story, zone, {});
  }

  /** The story was opened or its video played. Counts as shown, even if it never was visible long. */
  opened(story: StoryFacts, zone: Zone): void {
    this.note(story, zone, { opened: this.now() });
  }

  /** "Less like this", or that taken back. */
  dismissed(story: StoryFacts, zone: Zone, dismissed: boolean): void {
    this.note(story, zone, { dismissed });
  }

  /** Write what was collected. */
  async flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.pending.size === 0) return;
    const { keepMs, maxEntries } = getConfig().hashtagFollow.evidence;
    await this.locks.run(LOCK, async () => {
      const batch = this.pending;
      this.pending = new Map();
      const stored = (await this.storage.get<LoggedStory[]>("CACHE", KEY, REVISION)) ?? [];
      const kept = merge(stored, batch).filter((s) => this.now() - s.at <= keepMs);
      kept.sort((a, b) => a.at - b.at);
      await this.storage.set("CACHE", KEY, kept.slice(-maxEntries), REVISION);
    });
  }

  /** Forget everything (the feature was switched off). */
  async clear(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.pending.clear();
    await this.locks.run(LOCK, () => this.storage.delete("CACHE", KEY));
  }

  private note(story: StoryFacts, zone: Zone, extra: Pick<ShownStory, "opened" | "dismissed">): void {
    const { maxTopicsPerStory, flushMs } = getConfig().hashtagFollow.evidence;
    const id = storyId(story.url);
    const entry: LoggedStory = {
      id,
      at: this.now(),
      zone,
      outlet: story.outletDomain,
      topics: topicsOf(story).slice(0, maxTopicsPerStory),
      ...(story.viaTag ? { via: tagKey(story.viaTag) } : {}),
      ...extra,
    };
    this.pending.set(id, join(this.pending.get(id), entry));
    this.timer ??= setTimeout(() => {
      this.timer = null;
      void this.flush().catch((err) => log.warn("exposure log not written", err));
    }, flushMs);
    (this.timer as unknown as { unref?: () => void }).unref?.();
  }
}

/** One story seen again, in this edition or a later one: the first sight counts, an open or a dismissal is kept. */
function join(before: LoggedStory | undefined, next: LoggedStory): LoggedStory {
  if (!before) return next;
  const opened = before.opened ?? next.opened;
  const dismissed = next.dismissed ?? before.dismissed;
  return {
    ...before,
    topics: before.topics.length >= next.topics.length ? before.topics : next.topics,
    ...(opened !== undefined ? { opened } : {}),
    ...(dismissed !== undefined ? { dismissed } : {}),
  };
}

function merge(stored: readonly LoggedStory[], batch: ReadonlyMap<string, LoggedStory>): LoggedStory[] {
  const byId = new Map(stored.map((s) => [s.id, s]));
  for (const [id, entry] of batch) byId.set(id, join(byId.get(id), entry));
  return [...byId.values()];
}

/** FNV-1a over the address, twice with different seeds (53 bits are plenty for a few thousand stories). */
export function storyId(url: string): string {
  const run = (seed: number): number => {
    let h = seed;
    for (let i = 0; i < url.length; i++) h = Math.imul(h ^ url.charCodeAt(i), 0x01000193);
    return h >>> 0;
  };
  return `${run(0x811c9dc5).toString(36)}${run(0x9e3779b9).toString(36)}`;
}
