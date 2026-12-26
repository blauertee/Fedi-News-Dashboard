import type { InterestLearner, LearnedStep } from "../topics/InterestLearner.js";
import type { BlockedOutletStore } from "./BlockedOutletStore.js";
import type { DismissedStore } from "./DismissedStore.js";
import type { StorySnapshot } from "../ui/editionPage.js";

/** Takes one action back, completely. */
export type Undo = () => Promise<void>;

/**
 * What a story's menu does beyond the page: "More like this", "Less like this",
 * "Nothing more from …". Each takes effect with the next edition and can be
 * undone exactly — the affinities the click changed go back to what they were,
 * the story is no longer dismissed, the outlet no longer blocked (unless it
 * already was). DOM-free.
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
    return this.dismissed.has(story.canonicalUrl) || this.blocked.has(story.outletDomain);
  }

  async more(story: StorySnapshot): Promise<Undo> {
    const step = await this.deps.learner.wantMore(story.topics);
    return () => this.deps.learner.undo(step);
  }

  async less(story: StorySnapshot): Promise<Undo> {
    const step = await this.deps.learner.devalue(story.topics);
    const show = await this.dismiss(story);
    return async () => {
      await this.takeBack(step);
      await show();
    };
  }

  async block(story: StorySnapshot): Promise<Undo> {
    const { outletDomain } = story;
    const already = this.blocked.has(outletDomain);
    this.blocked.add(outletDomain);
    await this.deps.blockedOutlets.block(outletDomain);
    const show = await this.dismiss(story);
    return async () => {
      if (!already) {
        this.blocked.delete(outletDomain);
        await this.deps.blockedOutlets.unblock(outletDomain);
      }
      await show();
    };
  }

  private takeBack(step: LearnedStep): Promise<void> {
    return this.deps.learner.undo(step);
  }

  private async dismiss({ url }: StorySnapshot): Promise<Undo> {
    this.dismissed.add(url);
    this.deps.onDismissed(url, true);
    await this.deps.dismissedStories.add(url);
    return async () => {
      this.dismissed.delete(url);
      this.deps.onDismissed(url, false);
      await this.deps.dismissedStories.remove(url);
    };
  }
}
