import type { InterestLearner, LearnedStep } from "../topics/InterestLearner.js";
import type { BlockedOutletStore } from "./BlockedOutletStore.js";
import type { DismissedStore } from "./DismissedStore.js";
import type { StorySnapshot } from "../ui/editionPage.js";

/** Takes one action back, completely. `topic`: the one the action weighed on most, if it has a name worth saying. */
export type Undo = (() => Promise<void>) & { topic?: string };

/**
 * What a story's menu does beyond the page: "More like this", "Less like this",
 * "Nothing more from …". Each takes effect with the next edition and can be
 * undone exactly — the affinities the click changed go back to what they were
 * (also under a topic's new name, see `InterestLearner.undo`), the story is no
 * longer dismissed, the outlet no longer blocked (unless it already was). DOM-free.
 */
export class StorySteering {
  /** Dismissed stories and blocked outlets as they are now; the composer leaves them out. */
  readonly dismissed = new Set<string>();
  readonly blocked = new Set<string>();

  constructor(
    private readonly deps: {
      learner: InterestLearner;
      blockedOutlets: BlockedOutletStore;
      dismissedStories: DismissedStore;
      /** The story was dismissed, or brought back: the other tabs should know. */
      onDismissed(url: string, dismissed: boolean): void;
    },
  ) {}

  /** Read what is stored — also again before an edition is made: another tab may have hidden an outlet. */
  async load(): Promise<void> {
    for (const url of await this.deps.dismissedStories.load()) this.dismissed.add(url);
    this.setBlocked(await this.deps.blockedOutlets.getBlocked());
  }

  setBlocked(domains: Iterable<string>): void {
    this.blocked.clear();
    for (const d of domains) this.blocked.add(d);
  }

  /** Whether the next edition must do without this story. */
  excludes(story: { canonicalUrl: string; outletDomain: string }): boolean {
    return this.exclusionOf(story) !== null;
  }

  /** …and why. */
  exclusionOf(story: { canonicalUrl: string; outletDomain: string }): "dismissed" | "blocked" | null {
    return this.dismissed.has(story.canonicalUrl) ? "dismissed" : this.blocked.has(story.outletDomain) ? "blocked" : null;
  }

  async more(story: StorySnapshot): Promise<Undo> {
    const { learner } = this.deps;
    const step = await learner.wantMore(story.topics);
    return named(() => learner.undo(step), learner.mainTopic(step));
  }

  async less(story: StorySnapshot): Promise<Undo> {
    const { learner } = this.deps;
    const step = await learner.devalue(story.topics);
    await this.dismiss(story, { step });
    return named(() => this.restore(story.url), learner.mainTopic(step));
  }

  async block(story: StorySnapshot): Promise<Undo> {
    const { outletDomain } = story;
    const already = this.blocked.has(outletDomain);
    this.blocked.add(outletDomain);
    try {
      await this.deps.blockedOutlets.block(outletDomain);
    } catch (err) {
      if (!already) this.blocked.delete(outletDomain); // not kept, so not said to be
      throw err;
    }
    await this.dismiss(story, already ? {} : { hid: outletDomain });
    return () => this.restore(story.url);
  }

  /** Bring a dismissed story back, with everything its dismissal changed — in this tab or after a reload. */
  async restore(url: string): Promise<void> {
    const { dismissedStories, learner, blockedOutlets } = this.deps;
    const { step, hid } = (await dismissedStories.find(url)) ?? {};
    await dismissedStories.remove(url);
    this.dismissed.delete(url);
    this.deps.onDismissed(url, false);
    if (step) await learner.undo(step);
    if (hid) {
      this.blocked.delete(hid);
      await blockedOutlets.unblock(hid);
    }
  }

  private async dismiss({ url }: StorySnapshot, changed: { step?: LearnedStep; hid?: string }): Promise<void> {
    this.dismissed.add(url);
    try {
      await this.deps.dismissedStories.add(url, Date.now(), changed);
    } catch (err) {
      this.dismissed.delete(url);
      throw err;
    }
    this.deps.onDismissed(url, true); // once it is stored, as the message says
  }
}

function named(undo: () => Promise<void>, topic: string | null): Undo {
  return topic === null ? undo : Object.assign(undo, { topic });
}
