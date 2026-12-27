import type { FeedSource, MastodonApi } from "../mastodon/MastodonApi.js";
import type { Platform } from "./Bootstrap.js";
import { HashtagController } from "../hashtags/HashtagController.js";
import type { Zone } from "../hashtags/evidence.js";
import type { HashtagState, TagNotice } from "../hashtags/state.js";
import { ExposureWatcher } from "../ui/ExposureWatcher.js";
import type { FrontPage } from "../ui/FrontPage.js";
import type { HashtagActions } from "../ui/HashtagSettings.js";
import { noticeText } from "../ui/hashtagText.js";
import { storiesOf, type StorySnapshot } from "../ui/editionPage.js";
import { getConfig } from "../config/Config.js";
import { format, getStrings } from "../lang/Strings.js";
import { attempt } from "../util/attempt.js";

export interface HashtagFeatureOptions {
  platform: Platform;
  api: MastodonApi;
  feedSource: () => FeedSource;
  canFollow: () => Promise<boolean>;
  /** The sign-in that grants the permission to follow (reloads the page on success). */
  allowFollowing: () => void;
  /** Tell the other tabs that the stored state changed. */
  announce: () => void;
}

/**
 * Everything a page has to do with followed hashtags, in one place: notes what is
 * looked at and read (only while it is switched on), announces a change, and carries
 * out what the settings ask for. Opening a page reads storage and nothing else;
 * the network is used by the daily evaluation inside a refresh
 * (`controller.evaluate`) and by clicks.
 *
 * What is refused by the store (the profile was replaced meanwhile, the disk is full)
 * is logged and leaves the page as it is.
 */
export class HashtagFeature {
  readonly controller: HashtagController;
  private page: FrontPage | null = null;
  private say: (text: string) => void = () => {};
  private watcher: ExposureWatcher | null = null;
  /** The edition on screen when something was last noted, and where its stories stand. */
  private edition: { id: string; stories: Map<string, StorySnapshot>; zones: Map<string, Zone> } | null = null;
  private announced: number | null = null;
  private seenTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly opts: HashtagFeatureOptions) {
    const { platform } = opts;
    this.controller = new HashtagController({
      api: opts.api,
      storage: platform.storage,
      locks: platform.locks,
      feedSource: opts.feedSource,
      canFollow: opts.canFollow,
      onChanged: () => {
        opts.announce();
        void this.sync();
      },
    });
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) void attempt("keep what was looked at", this.controller.evidence.flush());
      else this.countAsSeen(); // a notice only counts while somebody can see it
    });
  }

  /** The front page is there. `say`: a short answer to a click. */
  attach(page: FrontPage, say: (text: string) => void): void {
    this.page = page;
    this.say = say;
    void this.sync();
  }

  /** Bring notice and watching in line with the stored state: when the page opens, and when anything changed. */
  async sync(): Promise<void> {
    const state = await attempt("read the followed hashtags", this.controller.state());
    if (!state || !this.page) return;
    this.watch(state.enabled);
    this.announce(state.notice);
  }

  // ---- what is looked at and read --------------------------------------------------

  /** A story was opened, or its video played. */
  opened(story: StorySnapshot): void {
    this.note(story.url, (s, zone) => this.controller.evidence.opened(s, zone));
  }

  /** "Less like this", or that taken back. */
  dismissed(url: string, dismissed: boolean): void {
    this.note(url, (s, zone) => this.controller.evidence.dismissed(s, zone, dismissed));
  }

  private watch(on: boolean): void {
    if (on && !this.watcher && typeof IntersectionObserver === "function") {
      this.watcher = new ExposureWatcher(this.page!.container, (url) => {
        this.note(url, (s, zone) => this.controller.evidence.shown(s, zone));
      });
    }
    if (!on) {
      this.watcher?.stop();
      this.watcher = null;
    }
  }

  /** Only the current edition counts: in a past one people look for something they know. */
  private note(url: string, log: (story: StorySnapshot, zone: Zone) => void): void {
    const page = this.page!;
    const { shown } = page;
    if (!this.watcher || !shown || page.showsPast) return;
    // Opening the rest of a section adds stories to the page.
    const stories = storiesOf(shown);
    if (this.edition?.id !== shown.id || this.edition.stories.size !== stories.length) {
      this.edition = { id: shown.id, stories: new Map(stories.map((s) => [s.url, s])), zones: page.zones() };
    }
    const story = this.edition.stories.get(url);
    const zone = this.edition.zones.get(url);
    if (story && zone) log(story, zone);
  }

  // ---- the announcement -------------------------------------------------------------

  /** One line on the page about the latest change, with the way back; it waits for a moment when nothing moves. */
  private announce(notice: TagNotice | null): void {
    const { keepMs } = getConfig().hashtagFollow.notice;
    const page = this.page!;
    if (!notice || Date.now() - notice.at > keepMs) {
      // Said and seen: on the page in front of the user it stays until the next step, elsewhere it is over.
      if (page.noticeInView !== "tag") page.setNotice("tag", null);
      return;
    }
    if (this.announced === notice.at) return;
    this.announced = notice.at;
    const s = getStrings().hashtags;
    const followed = notice.kind === "followed";
    const back = (): void => {
      page.setNotice("tag", null);
      void this.takeBack(notice);
    };
    page.setNotice("tag", {
      text: noticeText(notice),
      action: { label: followed ? s.undo : s.followAgain, onClick: back },
      onShown: () => this.countAsSeen(),
    });
  }

  /** It is on the page: after a moment it has been seen, here and in every other tab. */
  private countAsSeen(): void {
    if (this.seenTimer) clearTimeout(this.seenTimer);
    this.seenTimer = setTimeout(() => {
      this.seenTimer = null;
      const { page, announced } = this;
      if (document.hidden || announced === null || page?.shownNotice !== "tag") return;
      if (page.noticeInView !== "tag") return this.countAsSeen(); // further up than anybody looks right now
      void attempt("note that the change was announced", this.controller.noticeSeen(announced));
    }, getConfig().hashtagFollow.notice.seenMs);
  }

  private async takeBack(notice: TagNotice): Promise<void> {
    const s = getStrings().hashtags;
    const { tag, name } = notice;
    const followed = notice.kind === "followed";
    const work = followed ? this.controller.stop(tag) : this.controller.resume(tag, notice);
    const done = await attempt("take a hashtag back", work);
    this.say(format(done ? (followed ? s.stopped : s.followedAgain) : followed ? s.stopLater : s.failed, { tag: name }));
  }

  // ---- the settings --------------------------------------------------------------------

  /** Each resolves to the state as it is afterwards, whether or not the change could be made. */
  readonly actions: HashtagActions = {
    onHashtags: (on) => this.after("switch the hashtags", this.controller.setEnabled(on)),
    onStopHashtag: (tag, never) => this.after("stop a hashtag", this.controller.stop(tag, never)),
    onStopAllHashtags: () => this.after("stop all hashtags", this.controller.stopAll()),
    onAllowHashtag: (tag) => this.after("allow a hashtag again", this.controller.allowAgain(tag)),
    onAllowFollowing: () => this.opts.allowFollowing(),
  };

  private async after(what: string, change: Promise<unknown>): Promise<HashtagState> {
    await attempt(what, change);
    return this.controller.state();
  }
}
