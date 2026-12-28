import type { Platform } from "./Bootstrap.js";
import type { NewsPool } from "./NewsPool.js";
import type { WallMessage } from "./RefreshProtocol.js";
import type { TabChannel } from "../platform/sync/TabChannel.js";
import type { StartPageServices } from "../startpage/services.js";
import type { InterestLearner } from "../topics/InterestLearner.js";
import type { BlockedOutletStore } from "./BlockedOutletStore.js";
import type { NewsItem } from "../domain/models.js";
import type { HashtagFeature } from "./HashtagFeature.js";
import { DismissedStore } from "./DismissedStore.js";
import { EditionDesk } from "./EditionDesk.js";
import { EditionStore, type CurrentEdition, type Place } from "./EditionStore.js";
import { patiently } from "./patiently.js";
import { ReadHistoryStore } from "./ReadHistoryStore.js";
import { SavedStore } from "./SavedStore.js";
import { StorySteering, type Undo } from "./StorySteering.js";
import { StoryLanguageStore } from "./StoryLanguageStore.js";
import { PageGate } from "./loadStoryGate.js";
import { daypartOf, decideAfterRefresh, decideEdition, type EditionDecision } from "../ui/editionLogic.js";
import { asNewsItem, storiesOf, type EditionPage, type StorySnapshot } from "../ui/editionPage.js";
import { afterPress, editionFrom, openRest, queueOf, storiesIn } from "../ui/frontPageModel.js";
import { FrontPage, type EmptyState, type PageState } from "../ui/FrontPage.js";
import type { UpdateState } from "../ui/Masthead.js";
import type { NewTabHead } from "../ui/NewTabHead.js";
import type { Notice } from "../ui/Notice.js";
import type { SteerAction, StoryCard } from "../ui/StoryCard.js";
import { SavedDialog } from "../ui/SavedDialog.js";
import { Toast } from "../ui/Toast.js";
import { VideoPlayerDialog } from "../ui/VideoPlayerDialog.js";
import { ReadingView, type ArticleContext, type KnownArticle } from "../ui/ReadingView.js";
import { closeTopOverlay } from "../ui/overlays.js";
import { ArticleReader } from "../reader/ArticleReader.js";
import { WeatherDialog } from "../ui/WeatherDialog.js";
import { WhyDialog } from "../ui/WhyDialog.js";
import { RankingDialog, type RankingTable } from "../ui/RankingDialog.js";
import { noRankingPanel, rankingPanel } from "../ui/RankingPanel.js";
import { originsOf } from "../explain/origins.js";
import { readoutOf } from "../explain/readout.js";
import { placesOf } from "../explain/story.js";
import { BoostLog } from "../explain/BoostLog.js";
import type { TopicScoreFn } from "../topics/TopicScorer.js";
import { ExplainSwitch } from "./ExplainSwitch.js";
import { plainStatus } from "../ui/plainStatus.js";
import { actionLabel } from "../ui/statusText.js";
import { retryAtOf, toAppError, type AppError } from "../platform/net/NetErrors.js";
import { getConfig } from "../config/Config.js";
import { format, formatTime, getStrings, plural } from "../lang/Strings.js";
import { attempt } from "../util/attempt.js";
import { createLogger } from "../util/log.js";
import { domainOf, httpUrl } from "../util/url.js";

const log = createLogger("front-page");

export interface FrontPageDeps {
  platform: Platform;
  /** Date and weather above the search, where the page is a new tab. */
  head: NewTabHead | null;
  pool: NewsPool;
  /** Bring `pool` up to what is saved: read it the first time, take in what others have added since. */
  loadPool(): Promise<void>;
  channel: TabChannel<WallMessage>;
  services: StartPageServices;
  learner: InterestLearner;
  /** Notes what is read, if following hashtags is switched on, and announces a change. */
  hashtags: HashtagFeature;
  blockedOutlets: BlockedOutletStore;
  instance: string;
  /** Last successful refresh by any tab or the background. */
  lastRefreshAt(): Promise<number | null>;
  /** Whether there is a saved pool: an update that changed its shape has discarded it. */
  hasPool(): Promise<boolean>;
  /**
   * Fetch news now, through the shared lock; null unless it failed. The first time
   * ever it loads the whole feed. `onFetched`: the new stories are in the pool,
   * though the refresh isn't done yet.
   */
  refresh(onFetched?: () => void): Promise<AppError | null>;
  /** Score these stories by the interests as they are now; what they were scored by. */
  rescore(items: readonly NewsItem[]): Promise<TopicScoreFn>;
  /** Put what a refresh still running has found so far into the pool. */
  takeArrived(): void;
  /** Whether the pool reaches back over the whole time span (a first load fills it step by step). */
  isPoolFull(): Promise<boolean>;
  /** What to say, and offer, when there is no story at all. */
  emptyState(): EmptyState;
  onSignIn(): void;
  onOpenSources(): void;
  onOpenInterests(): void;
  onOpenSettings(): void;
  /** To the weather's town, in the settings. */
  onChangeTown(): void;
}

/**
 * The life of the front page in one tab: which edition is on screen, when a new
 * one takes its place, and what the user does with the stories.
 *
 * The rule behind all of it (docs/ARCHITECTURE.md, "Editions"): **a page being
 * looked at never changes by itself.** Refreshes only fill the pool and update the
 * control in the bar. Another edition appears when the page is opened or shown
 * again (`decideEdition`), when a newer one was made in another tab and this one
 * was hidden, or when the user asks. One exception, once: an edition that was due but
 * couldn't be made for want of a connection comes by itself, as long as nobody has
 * touched the page in the meantime (`overdue`).
 */
export class FrontPageController {
  readonly editions: EditionStore;
  readonly steering: StorySteering;
  readonly languages: StoryLanguageStore;
  /** Which stories are left out because of where they come from. */
  readonly sources: PageGate;
  readonly saved: SavedStore;
  readonly history: ReadHistoryStore;
  readonly player: VideoPlayerDialog;
  readonly page: FrontPage;
  /** Articles in the app itself, on a target that opens them so (`Platform.inAppReader`). */
  private readonly reading: ReadingView | null = null;
  private readonly desk: EditionDesk;
  private readonly toast = new Toast();
  private readonly why: WhyDialog;
  private readonly explain: ExplainSwitch;
  private readonly ranking: RankingDialog;
  /** How the edition on screen came about, if its read-outs show it: the panel and the table go by the same. */
  private ranked: RankingTable | null = null;
  private readonly weatherDialog: WeatherDialog;
  private readonly savedDialog: SavedDialog;
  /** The current edition as this tab knows it — also while a past one is on screen. */
  private current: CurrentEdition | null = null;
  private read = new Set<string>();
  private savedUrls = new Set<string>();
  /** Read in another tab while this one was being looked at. */
  private readLater = new Set<string>();
  /** Stories of the current edition whose picture doesn't load. */
  private broken = new Set<string>();
  private error: AppError | null = null;
  /** The last successful refresh by anybody, as far as this tab has heard. */
  private refreshedAt: number | null = null;
  /** The last input in this tab (`performance.now()`). */
  private usedAt = 0;
  /** The user pressed "Check for news", and what came of it is still on show. */
  private asked = false;
  /** …and the answer isn't there yet. */
  private checking = false;
  private askedTimer: ReturnType<typeof setTimeout> | null = null;
  private previewTimer: ReturnType<typeof setTimeout> | null = null;
  private previewDirty = false;
  private awayTimer: ReturnType<typeof setTimeout> | null = null;
  /** An edition is being decided on or prepared. */
  private busy = false;
  /** The settings asked for a new edition while one was being dealt with. */
  private renewLater = false;
  /** Whether the pool covered the whole time span when it was last looked at; only a provisional edition asks. */
  private isFilled = false;
  /**
   * A new edition was due, the news for it couldn't be fetched, and the page has the
   * last one (`edition`) back up, `since` (`performance.now()`). `refreshedAt`: the
   * last successful refresh then; `failures`: those that have failed since.
   */
  private overdue: { edition: string; since: number; refreshedAt: number | null; failures: number } | null = null;
  private stopped = false;

  constructor(
    root: HTMLElement,
    private readonly deps: FrontPageDeps,
  ) {
    const { platform } = deps;
    const { storage } = platform;
    this.editions = new EditionStore(storage, platform.locks);
    this.saved = new SavedStore(storage);
    this.history = new ReadHistoryStore(storage);
    this.languages = new StoryLanguageStore(storage);
    this.sources = new PageGate(storage);
    this.steering = new StorySteering({
      learner: deps.learner,
      blockedOutlets: deps.blockedOutlets,
      dismissedStories: new DismissedStore(storage),
      onDismissed: (url, dismissed) => {
        if (!dismissed) deps.hashtags.dismissed(url, false);
        deps.channel.post({ type: "dismissed", url, dismissed });
      },
    });
    const { pool } = deps;
    this.explain = new ExplainSwitch(storage);
    this.desk = new EditionDesk({ storage, pool, editions: this.editions, history: this.history, steering: this.steering, languages: this.languages, sources: this.sources, rescore: (items) => deps.rescore(items), explain: this.explain });
    this.player = new VideoPlayerDialog(root, {
      embeds: platform.embeds,
      onOpenExternal: (url) => platform.opener.open(url),
      onOpen: (item) => {
        const story = this.storyOf(item.canonicalUrl);
        if (story) deps.hashtags.opened(story);
        void attempt("learn from a click", deps.learner.reinforce(item.topics));
      },
      onStart: (item) => this.markRead(item.canonicalUrl),
      onShown: (shown) => platform.deviceBars?.hide(shown),
      nextAfter: (item) => this.videoAfter(item),
      save: {
        has: (item) => this.savedUrls.has(item.canonicalUrl),
        set: (item, saved) => {
          const story = this.storyOf(item.canonicalUrl);
          if (!story) return;
          this.page.setSaved(story.url, saved);
          void this.save(story, saved);
        },
      },
    });
    this.page = new FrontPage(root, {
      onOpen: (story, url) => this.open(story, url),
      onSeen: (story) => this.seen(story),
      onPlay: (story) => {
        this.page.keepPlace(); // the player adds its own entry to the history
        this.player.open(asNewsItem(story));
      },
      onPlayAll: () => {
        const videos = this.page.viewById("videos");
        this.page.keepPlace();
        if (videos) this.player.openQueue(queueOf(videos).map(asNewsItem));
      },
      canPlay: (story) => this.player.canPlay(asNewsItem(story)),
      onSave: (story, saved) => void this.save(story, saved),
      onSteer: (action, story, card) => void this.steer(action, story, card),
      onMenu: () => this.toast.hide(),
      onNoPictures: (urls) => {
        const id = this.page.shown?.id;
        if (id && !this.page.showsPast) void attempt("note missing pictures", this.editions.saveBroken(id, urls));
      },
      onBringBack: (story, card) => {
        this.page.unhideStory(card);
        void attempt("undo", this.steering.restore(story.url));
      },
      onOpenRest: async (view) => {
        const page = this.page.shown;
        if (!page) return;
        const count = afterPress(page, view);
        openRest(page, (await attempt("open the rest of a section", this.editions.loadRest(page.id))) ?? null, { [view]: count });
        void attempt("note what is open", this.editions.saveOpened(page.id, view, count));
      },
      onPlace: (place) => void attempt("note the place", this.editions.savePlace(place)),
      onCheck: () => void attempt("check for news", this.check()),
      onShowNew: () => void attempt("make a new edition", this.showNew()),
      loadPastEditions: () => this.editions.listPastEditions(),
      onEdition: (id) => void attempt("show an edition", this.showEdition(id)),
      onReturnTo: (place) => void attempt("go back to an edition", this.returnTo(place)),
      onOpenExternal: (url) => platform.opener.open(url),
      onOpenSources: () => deps.onOpenSources(),
      onOpenInterests: () => deps.onOpenInterests(),
      onOpenSaved: () => void this.savedDialog.open(),
      onOpenSettings: () => deps.onOpenSettings(),
      onOpenRanking: () => this.openRanking(),
      onOpenWeather: () => void attempt("show the weather", this.openWeather()),
    }, deps.head);
    deps.hashtags.attach(this.page, (text) => this.toast.show(text));
    // After the page has built its frame, which empties `root`.
    root.append(this.player.element);
    this.ranking = new RankingDialog(root, (article) => this.explainArticle(article.url, article.title));
    this.why = new WhyDialog(root, (url) => platform.opener.open(url)); // after the table, over which it can open
    this.weatherDialog = new WeatherDialog(root, { onOpenExternal: (url) => platform.opener.open(url), onChangeTown: () => deps.onChangeTown() });
    this.savedDialog = new SavedDialog(root, {
      loadSaved: () => this.saved.list(),
      loadRead: () => this.history.list(),
      onOpen: (url) => platform.opener.openArticle(url),
      onRemove: async (story) => {
        const mark = (saved: boolean): void => {
          if (saved) this.savedUrls.add(story.url);
          else this.savedUrls.delete(story.url);
          this.page.setSaved(story.url, saved);
          this.reading?.setSaved(story.url, saved);
        };
        const done = await attempt("remove a saved story", this.saved.remove(story.url).then(() => true));
        if (!done) return this.toast.show(getStrings().toast.notKept);
        mark(false);
        this.toast.show(getStrings().toast.removed, () => {
          mark(true);
          void attempt("undo", this.saved.restore(story).then(() => this.savedDialog.refresh()));
        });
      },
    });
    if (platform.inAppReader) this.reading = this.createReadingView(root, platform.inAppReader); // last: it opens over all of these
  }

  /** Close what stands over the page: the player, else the window on top — in the reading view the article on top. */
  closeTopmost(): boolean {
    if (this.player.isOpen) {
      this.player.close();
      return true;
    }
    if (this.reading?.isOpen) {
      this.reading.back();
      return true;
    }
    return closeTopOverlay();
  }

  private createReadingView(root: HTMLElement, opener: NonNullable<Platform["inAppReader"]>): ReadingView {
    const reader = new ArticleReader(this.deps.platform.net);
    const { prefs } = this.deps.services;
    const view = new ReadingView(root, {
      read: (url) => reader.read(url),
      about: (url) => this.contextOf(url),
      onOpenExternal: (url) => opener.open(url),
      onOpen: (url) => {
        const story = this.storyOf(url) ?? this.storyWith(url);
        if (story) this.open(story, url);
        else opener.openArticle(url);
      },
      onSave: (article, saved) => {
        this.page.setSaved(article.url, saved);
        void this.save(article, saved).then(() => this.savedDialog.refresh());
      },
      textSize: () => prefs.readingSize(),
      onTextSize: (size) => void attempt("keep the text size", prefs.setReadingSize(size)),
    });
    opener.attach((url) => void attempt("show an article", view.show(url)));
    return view;
  }

  /** What the page knows of an article: a story on it, one in "Also in …", one saved or read earlier — or just its address. */
  private async contextOf(url: string): Promise<ArticleContext> {
    const isSaved = this.savedUrls.has(url);
    const known = ({ url, title, outlet, publishedAt }: KnownArticle): KnownArticle => ({ url, title, outlet, publishedAt });
    const story = this.storyOf(url);
    if (story) {
      const onPage = this.page.shown ? storiesOf(this.page.shown) : [];
      const followUps = onPage.filter((s) => s.url !== url && s.follows === story.title).map(known);
      const { description, imageUrl, members, follows } = story;
      return { ...known(story), teaser: description.trim(), imageUrl, isSaved, also: members.map(known), followUps, ...(follows === undefined ? {} : { follows }) };
    }
    const around = this.storyWith(url);
    const member = around?.members.find((m) => m.url === url);
    const listed = member ?? [...(await this.saved.list()), ...(await this.history.list())].find((s) => s.url === url);
    const also = around && member ? [around, ...around.members].filter((m) => m.url !== url).map(known) : [];
    return { ...(listed ? known(listed) : { url, title: "", outlet: domainOf(url), publishedAt: "" }), teaser: "", imageUrl: null, isSaved, also, followUps: [] };
  }

  /** The story another outlet's article belongs to. */
  private storyWith(url: string): StorySnapshot | null {
    const shown = this.page.shown;
    return (shown && storiesOf(shown).find((s) => s.members.some((m) => m.url === url))) ?? null;
  }

  // ---- opening, leaving, coming back ------------------------------------------------------

  /** The page was opened: show the stored edition at once, or prepare a new one if it is time for that. */
  async start(): Promise<void> {
    const [stored, read, saved] = await Promise.all([
      this.editions.load(),
      this.history.list(),
      this.saved.list(),
      this.steering.load(),
      this.languages.load(),
      this.applySimpleMode(),
      this.renderWeather(),
    ]);
    this.current = stored;
    this.read = new Set(read.map((r) => r.url));
    this.savedUrls = new Set(saved.map((s) => s.url));
    this.deps.platform.hostAccess?.onChange(() => void this.showHostAccess());
    try {
      await this.decide(true);
    } catch (err) {
      // A stored edition nobody can draw must not leave every new tab blank: away with it.
      log.error("couldn't show the edition; making another", err);
      await attempt("forget the editions", this.editions.clear());
      this.current = null;
      await this.compose("replace");
    }
    await attempt("note the time", this.editions.touchLastSeen(Date.now(), true));
    this.watchPresence();
  }

  stop(): void {
    this.stopped = true;
    for (const timer of [this.previewTimer, this.awayTimer, this.askedTimer]) if (timer) clearTimeout(timer);
    this.player.close();
  }

  private watchPresence(): void {
    const here = (): void => {
      this.usedAt = performance.now();
      this.page.keepDate();
      void attempt("note the time", this.editions.touchLastSeen(Date.now()));
    };
    for (const type of ["pointerdown", "keydown", "wheel", "touchstart"]) {
      window.addEventListener(type, here, { passive: true });
    }
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        this.takeOverReads();
        void attempt("note the time", this.leave());
        // Away long enough: prepare the new edition now, not in front of the user.
        this.awayTimer = setTimeout(() => void attempt("look for a new edition", this.reconsider()), getConfig().ui.edition.awayMs);
        return;
      }
      if (this.awayTimer) clearTimeout(this.awayTimer);
      this.awayTimer = null;
      void this.comeBack();
    });
  }

  /**
   * The tab is hidden: somebody was here until now — unless nobody had been for a long
   * while (the page was left open overnight, and the first thing done is to open a new
   * tab). Then the break is that new tab's to find.
   */
  private async leave(): Promise<void> {
    const now = Date.now();
    const seen = await this.editions.loadLastSeen();
    const wasAway = seen !== null && now - seen >= getConfig().ui.edition.awayMs && !this.player.isOpen;
    if (!wasAway) await this.editions.touchLastSeen(now, true);
  }

  /** The tab is shown again. */
  private async comeBack(): Promise<void> {
    this.page.keepDate();
    this.noteRegionTold();
    await attempt("look for a new edition", this.reconsider(performance.now()));
    await attempt("note the time", this.editions.touchLastSeen(Date.now(), true));
    this.poolChanged(); // what came meanwhile, or how old it all is by now
  }

  /**
   * The tab is hidden, or was shown again at `since` (`performance.now()`): take over a
   * newer edition, or make one if it is time — but not once somebody uses the page.
   */
  private async reconsider(since?: number): Promise<void> {
    if (this.stopped || this.busy || this.page.showsPast || this.player.isOpen || document.querySelector("dialog[open]")) return;
    this.takeOverReads();
    const stored = await this.editions.load();
    if (stored && stored.edition.id !== this.current?.edition.id) {
      if (this.isUsed(since)) return;
      this.current = stored;
      return this.showCurrent("replace");
    }
    await this.decide(false, since);
  }

  /** Whether there was any input since the page was shown: from then on it stays as it is. */
  private isUsed(since: number | undefined): boolean {
    return since !== undefined && this.usedAt > since;
  }

  /** An edition has been dealt with: news that came meanwhile still have to be looked at. */
  private done(): void {
    this.busy = false;
    if (this.renewLater) return void attempt("make a new edition", this.renew());
    if (this.previewDirty) this.poolChanged();
  }

  /** The settings no longer allow what the current edition shows (`EditionStore.outdate`): make another, now. */
  async renew(): Promise<void> {
    this.renewLater = this.busy;
    if (this.busy) return;
    // Made already by whoever was busy, or the first one still to come: either goes by the new settings.
    if (!this.current || !(await this.editions.isOutdated())) return this.poolChanged();
    this.busy = true;
    try {
      await this.compose("push");
    } finally {
      this.done();
    }
  }

  /** The region was set or cleared (stored), or there is news of its places. */
  regionChanged(): void {
    void attempt("say what becomes of the region", this.sayRegion());
    if (document.hidden) void attempt("look for a new edition", this.reconsider());
  }

  /**
   * Whoever has set a region looks for its section, and it may not be there: the names of the
   * region's places take minutes, or there are too few stories from there. The page says which it is
   * — and, as it never changes by itself, offers the edition made with the names once they have come.
   *
   * All of it follows from what is stored and what is on the page, so a new tab and a reload say the same —
   * but that there are too few stories only once per edition: for days nothing may change about it.
   */
  private async sayRegion(): Promise<void> {
    const { region } = this.deps.services;
    const page = this.current?.page;
    const [home, outdated, isTold] = await Promise.all([region.region(), this.editions.isOutdated(), page ? this.editions.isRegionTold(page.id) : false]);
    const isThere = page?.blocks.some((b) => b.section === "region") === true;
    // With the section on the page there is nothing to wait for: its places needn't even be read.
    const isHere = home === null || (isThere && !outdated) || (await region.places()) === "here";
    const needsConsent = !isHere && (await region.needsConsent());
    if (!page || this.current?.page !== page || this.page.shown?.id !== page.id) return; // when it is back on screen
    const { onPage: s, needsConsent: consent, allow } = getStrings().region;
    const say = (notice: Notice | null): void => this.page.setNotice("region", notice, { urgent: true });
    if (home && outdated) {
      // Without the names: another edition is made anyway, when the settings close.
      if (isHere) say({ text: s.ready, action: { label: s.show, onClick: () => void attempt("make a new edition", this.showRegion()) } });
      return;
    }
    if (needsConsent && !isThere) return say({ text: consent, action: { label: allow, onClick: () => void attempt("ask for the region's places", this.allowRegion()) } });
    if (!isHere && !isThere) return say({ text: s.waiting });
    say(null);
    if (home === null || isThere) return this.page.setNotice("few", null);
    if (isTold) return; // if it was here, it stands until the next step
    this.page.setNotice("few", {
      text: plural(s.few, getConfig().ui.edition.section.minStories, { region: home.name }),
      helper: { text: s.fewHelp, action: { label: getStrings().settings.findSources, onClick: () => this.deps.onOpenSources() } },
      onShown: () => this.noteRegionTold(),
    });
    this.noteRegionTold(); // the same words stood there already
  }

  /** The page says that the region has too few stories, and somebody can see it. */
  private noteRegionTold(): void {
    const page = this.current?.page;
    if (!page || document.hidden || this.page.shownNotice !== "few") return;
    void attempt("note what was said of the region", this.editions.saveRegionTold(page.id));
  }

  /** The browser wants to be asked before the region's places are fetched, and wasn't yet: a loaded settings file doesn't bring its answer. */
  private async allowRegion(): Promise<void> {
    const { region } = this.deps.services;
    const asked = region.allow(); // straight from the click; then it takes a while
    this.page.setNotice("region", { text: getStrings().region.onPage.waiting }, { asked: true });
    if ((await asked) && (await region.places()) === "here") await this.editions.outdate();
    await this.sayRegion();
  }

  /** The edition with the region's places: made now, or by another tab meanwhile. */
  private async showRegion(): Promise<void> {
    if (await this.editions.isOutdated()) await this.renew();
    else {
      this.current = (await this.editions.load()) ?? this.current;
      await this.showCurrent("push");
    }
    this.page.focusView(); // the button pressed is gone
  }

  /** Ask `decideEdition`, and do what it says. `opening`: nothing is on screen yet. `since`: see `reconsider`. */
  private async decide(opening: boolean, since?: number): Promise<void> {
    this.busy = true;
    try {
      const { current } = this;
      const edition = current?.edition ?? null;
      const lastSeenAt = await this.editions.loadLastSeen();
      if (!current) await this.deps.loadPool();
      // What a refresh brought is worth nothing once it was discarded: then there was none.
      const lastRefreshAt = current || (await this.deps.hasPool()) ? await this.deps.lastRefreshAt() : null;
      this.refreshedAt = lastRefreshAt;
      if (current && (await this.editions.isOutdated())) return this.isUsed(since) ? undefined : await this.compose(opening ? "replace" : "push");
      const state = { now: Date.now(), edition, lastSeenAt, lastRefreshAt, online: navigator.onLine !== false };
      // Counting takes the whole pool; most of the time the answer is "keep" without it.
      let decision = decideEdition({ ...state, qualifying: () => Infinity });
      if (decision.action === "compose") {
        await this.deps.loadPool();
        const count = current ? await this.desk.count(current) : 0;
        decision = decideEdition({ ...state, qualifying: () => count });
      }
      if (decision.action === "refresh-then-compose") {
        if (document.hidden && !opening) return; // when somebody comes back
        if (this.isUsed(since)) return;
        decision = await this.refreshFirst(decision); // from here on no story is on the page
        if (decision.stale && current) this.overdue = { edition: current.edition.id, since: performance.now(), refreshedAt: lastRefreshAt, failures: 0 };
      }
      // The first edition had to do without the older stories of the day: now they are there.
      const complete =
        current?.provisional === true && !(await this.isBegun(current, lastSeenAt)) && (await this.deps.isPoolFull());
      if (this.page.shown !== null && this.isUsed(since)) return;
      if (decision.action === "compose") await this.compose(opening ? "replace" : "push");
      else if (complete) await this.compose("replace");
      else if (opening || this.page.shown === null) {
        await this.showCurrent("replace", undefined, await this.lastPlace());
        this.offerToReadOn();
      }
      this.showStale(decision.stale);
    } finally {
      this.done();
    }
  }

  /** Whether somebody is in the middle of an edition: has moved in it or read a story, and not been away since. */
  private async isBegun({ page }: CurrentEdition, lastSeenAt: number | null): Promise<boolean> {
    if (lastSeenAt === null || Date.now() - lastSeenAt >= getConfig().ui.edition.awayMs) return false;
    return storiesOf(page).some((s) => this.read.has(s.url)) || (await this.editions.loadPlace(page.id)) !== null;
  }

  /** Where to open the current edition: where this tab was, else where the user was in any tab a moment ago. */
  private async lastPlace(): Promise<Place | undefined> {
    const id = this.current?.page.id;
    if (!id) return undefined;
    const left = await this.editions.loadPlace(id);
    const own = this.page.ownPlace(id);
    if (own) return { edition: id, done: left?.done ?? [], at: Date.now(), ...own };
    // A new tab with its field for a search opens at the top: a place further down is taken up by the full page only.
    if (left && (this.page.isNewTab || Date.now() - left.at > getConfig().ui.frontPage.restoreMs)) return { ...left, view: "overview", y: 0 };
    return left ?? undefined;
  }

  /** Opened again with the overview read through: say so, with the way on. Never while somebody reads. */
  private offerToReadOn(): void {
    const on = this.page.readOn;
    if (!on) return;
    this.page.setNotice("readOn", { text: getStrings().view.overviewRead, action: { label: on.label, onClick: () => on.go() } });
  }

  /** The pool is old: wait a moment for a refresh, with a page that says so. */
  private async refreshFirst(decision: EditionDecision): Promise<EditionDecision> {
    const { current } = this;
    const edition = current?.edition ?? null;
    this.page.showWaiting(daypartOf(Date.now()), edition === null);
    let isFetched = (): void => {};
    const fetched = new Promise<"done">((resolve) => (isFetched = () => resolve("done")));
    const { composeWaitMs, composeRetryMs, composeRetries } = getConfig().ui.edition;
    const refreshed = patiently(() => this.deps.refresh(isFetched).catch(toAppError), { // e.g. the store can't be read
      pauseMs: composeRetryMs,
      retries: composeRetries,
      until: performance.now() + composeWaitMs,
      goOn: () => !this.stopped && navigator.onLine !== false,
    }).then((error) => error === null);
    let outcome = await Promise.race<"done" | "failed" | "timeout">([
      fetched,
      refreshed.then((ok) => (ok ? "done" : "failed")),
      after(composeWaitMs).then(() => "timeout" as const),
    ]);
    await this.deps.loadPool();
    if (outcome === "timeout") this.deps.takeArrived(); // better than yesterday's edition
    // The very first edition is worth waiting for: made of the first few stories it would be out of date at once.
    if (edition === null && outcome === "timeout") outcome = (await refreshed) ? "done" : "failed";
    const count = current ? await this.desk.count(current) : 0;
    return decideAfterRefresh(outcome, { edition, qualifying: () => count, reason: decision.reason });
  }

  /** `note`: see `showCurrent`. `wanted`: asked once it is made — if not any more, it waits to be asked for. */
  private async compose(entry: "push" | "replace", note?: number, wanted: () => boolean = () => true): Promise<void> {
    await this.deps.loadPool();
    const outdated = await this.editions.isOutdated();
    const made = await this.desk.compose(this.current, !(await this.deps.isPoolFull()));
    if (!made) {
      // Everything read: the edition stays, unless it had to go.
      if (this.current && !outdated) return this.showCurrent(entry);
      this.current = null;
      return this.showEmpty();
    }
    this.deps.channel.post({ type: "edition", id: made.edition.id });
    if (!wanted()) return void (this.previewDirty = true); // offered (`showNew` finds it stored)
    this.current = made;
    this.showStale(null);
    await this.showCurrent(entry, note);
  }

  /** Whether the edition on screen should have been another, and nobody has touched it yet. */
  private get isOverdue(): boolean {
    const { overdue } = this;
    return overdue !== null && this.page.shown?.id === overdue.edition && !this.isUsed(overdue.since);
  }

  /** …and by now the news for it have come. What was there before is no reason: it was no reason then. */
  private get canMakeUp(): boolean {
    return this.isOverdue && this.refreshedAt !== this.overdue!.refreshedAt;
  }

  /** The edition that was due takes its place now, once, and says so. */
  private async makeUp(count: number): Promise<void> {
    const before = this.page.shown;
    this.busy = true;
    try {
      await this.compose("replace", undefined, () => this.isOverdue);
      const page = this.page.shown;
      if (page && page !== before) this.page.setNotice("note", newsNote(page, count));
    } finally {
      this.overdue = null;
      this.done();
    }
  }

  /**
   * Put the current edition on screen. `note`: it is new, with this many new
   * stories — start at its top and say so. Else go back to where the user was.
   */
  private async showCurrent(entry: "push" | "replace" | "none", note?: number, at?: Place): Promise<void> {
    const { current } = this;
    if (!current) return this.showEmpty();
    const { page } = current;
    const [stored, broken, readouts] = await Promise.all([this.editions.loadPlace(page.id), this.editions.loadBroken(page.id), this.readouts(page), this.reopen(page)]);
    this.broken = new Set(broken);
    const left = note === undefined && stored ? this.page.placeHere(stored) : null;
    const place = at ? { ...at, done: left?.done ?? [] } : left;
    this.page.show(page, { ...this.pageState(place), ...readouts }, entry);
    this.page.setNotice("past", null);
    void this.showTrouble(); // it names the edition on screen
    if (this.page.isBlank) return this.showEmpty();
    this.page.setNotice("note", note !== undefined && note > 0 ? newsNote(page, note) : null);
    this.page.setNotice("readOn", null);
    void attempt("say what becomes of the region", this.sayRegion());
    if (note !== undefined) this.page.focusView();
    this.say({ kind: "current" });
    this.poolChanged();
  }

  /** What was opened of an edition on this device is open again. */
  private async reopen(page: EditionPage): Promise<void> {
    await attempt("open what was open", (async () => {
      const opened = await this.editions.loadOpened(page.id);
      if (Object.keys(opened).length > 0) openRest(page, await this.editions.loadRest(page.id), opened);
    })());
  }

  private showEmpty(): void {
    this.page.showEmpty(this.deps.emptyState());
  }

  private pageState(place: PageState["place"]): PageState {
    return { read: this.read, saved: this.savedUrls, dismissed: this.steering.dismissed, broken: this.broken, place };
  }

  private showStale(stale: EditionDecision["stale"]): void {
    const page = this.current?.page;
    const s = getStrings().edition;
    const text = stale && page ? format(this.isOverdue ? s.overdue : s.stale, { from: editionFrom(page, Date.now()) }) : null;
    this.page.setNotice("stale", text ? { text } : null);
  }

  // ---- anything new? -------------------------------------------------------------------------

  /**
   * A first load has filled the pool: replace a provisional edition if nobody is looking
   * (`isCovered`: something else is in front of it). Else the bar offers it.
   */
  poolFilled(isCovered = false): void {
    if (document.hidden || isCovered) void attempt("complete the first edition", this.reconsider());
    this.poolChanged();
  }

  /** The pool has other stories than before: say so in the bar — nowhere else. */
  poolChanged(): void {
    if (this.stopped) return;
    if (document.hidden || this.page.showsPast) {
      this.previewDirty = true;
      return;
    }
    if (this.previewTimer) clearTimeout(this.previewTimer);
    this.previewTimer = setTimeout(() => void this.preview(), getConfig().ui.frontPage.previewDelayMs);
  }

  private async preview(): Promise<void> {
    this.previewTimer = null;
    this.previewDirty = false;
    if (this.isPreparing()) return;
    await this.deps.loadPool();
    this.refreshedAt = await this.deps.lastRefreshAt();
    // Asked again: meanwhile the page may have begun to wait for the news of the morning, and
    // it is empty because of that — not because it wants whatever stories there are.
    if (this.isPreparing()) return;
    const { current } = this;
    if (!current || this.page.shown === null) {
      // Nothing on the page, so nothing can be moved: the first stories appear by themselves.
      if (this.page.shown === null && this.deps.pool.currentItems.length > 0) await this.compose("replace");
      return;
    }
    if (current.provisional) this.isFilled = await this.deps.isPoolFull();
    const least = this.asked || this.canMakeUp ? 1 : getConfig().ui.edition.minNewForLine;
    // Most openings: nothing has come since. That is quick to see, a dry run isn't.
    if (!this.desk.hasArrivals(current, 1)) return this.say({ kind: this.asked ? "none" : "current" });
    // A few, not yet worth an edition: nothing to offer, but "up to date" would be untrue.
    if (!this.desk.hasArrivals(current, least)) return this.say({ kind: "idle" });
    const { newUrls } = await this.desk.preview(current);
    if (this.isPreparing() || current !== this.current) return;
    if (newUrls.length > 0 && this.canMakeUp) return this.makeUp(newUrls.length);
    if (newUrls.length >= least) {
      this.page.setNotice("stale", null); // some have arrived after all
      this.say({ kind: "new", count: newUrls.length });
    } else if (this.asked) this.say({ kind: "none" });
    else this.say({ kind: newUrls.length > 0 ? "idle" : "current" });
  }

  /** Whether an edition is being dealt with. Then the pool is looked at again afterwards (`done`). */
  private isPreparing(): boolean {
    if (this.busy) this.previewDirty = true;
    return this.busy;
  }

  private say(state: UpdateState): void {
    // A look at the pool from before the user asked may end only now: it isn't the answer.
    if (this.checking) return;
    // Without a connection or a sign-in there is nothing to press here: the message says what is the matter.
    if (state.kind !== "new" && this.isCutOff) return this.page.setUpdate({ kind: "silent" });
    // Made of the last few hours, it isn't up to date, whether anything new has come or not.
    if (state.kind !== "new" && this.current?.provisional) return this.page.setUpdate({ kind: this.isFilled ? "complete" : "filling" });
    this.page.setUpdate(state.kind === "current" && !this.isUpToDate ? { kind: "idle" } : state);
  }

  /** Whether somebody has looked for news lately, and could. */
  private get isUpToDate(): boolean {
    const age = this.refreshedAt === null ? Infinity : Date.now() - this.refreshedAt;
    return this.error === null && age < getConfig().ui.edition.staleRefreshMs;
  }

  private get isCutOff(): boolean {
    return navigator.onLine === false || this.error?.kind === "auth" || this.error?.kind === "signIn";
  }

  /** "Check for news". */
  private async check(): Promise<void> {
    if (this.busy || this.checking) return;
    this.checking = true;
    this.page.setUpdate({ kind: "checking" });
    this.asked = true;
    if (this.askedTimer) clearTimeout(this.askedTimer);
    const error = await this.deps.refresh().finally(() => (this.checking = false));
    if (error === null) await this.preview();
    else this.say({ kind: "idle" });
    await this.showTrouble();
    this.askedTimer = setTimeout(() => {
      this.asked = false;
      this.poolChanged();
    }, getConfig().ui.frontPage.noneNewMs);
  }

  /** "Show n new stories": a new edition — or the one another tab has made meanwhile, if that is as new. */
  private async showNew(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const before = this.current;
      const news = await this.desk.count(before);
      const stored = await this.editions.load();
      if (stored && stored.edition.id !== before?.edition.id) {
        this.current = stored;
        if ((await this.desk.count(stored)) < getConfig().ui.edition.minNewForLine) {
          return await this.showCurrent("push", news);
        }
      }
      this.asked = false;
      await this.compose("push", news);
    } finally {
      this.done();
    }
  }

  /** Show a past edition, or (null, or the current one's id) go back to the current one. */
  private async showEdition(id: string | null, entry: "push" | "none" = "push", at: Place | null = null): Promise<void> {
    if (id === null) return this.showCurrent(entry);
    const page = await this.editions.loadPastEdition(id);
    if (!page) return this.showCurrent("replace");
    await this.reopen(page);
    const s = getStrings().edition;
    this.page.show(page, { ...this.pageState(at), dismissed: new Set(), current: this.current?.page ?? null, ...(await this.readouts(page)) }, entry);
    this.page.setNotice("note", null);
    this.page.setNotice("readOn", null);
    this.page.setNotice("past", {
      text: format(s.viewingPast, { from: editionFrom(page, Date.now()) }),
      action: { label: s.toCurrent, onClick: () => void this.showEdition(null) },
    });
  }

  /** Back or Forward led to another edition. */
  private returnTo(place: Place): Promise<void> {
    if (place.edition === this.current?.edition.id) return this.showCurrent("none", undefined, place);
    return this.showEdition(place.edition, "none", place);
  }

  // ---- trouble ---------------------------------------------------------------------------------

  /** How the last refresh in this tab ended; null: well. */
  setError(error: AppError | null): void {
    this.error = error;
    if (error && this.overdue) this.overdue.failures++;
    // News arrive again: nothing may say any longer that they don't.
    if (error === null && navigator.onLine !== false) this.page.setNotice("stale", null);
    void this.showTrouble();
  }

  /** What is wrong, in words for the user, if it is worth saying; the fix is behind "What you can do". */
  async showTrouble(): Promise<void> {
    const { instance } = this.deps;
    const lastRefreshAt = await this.deps.lastRefreshAt();
    this.refreshedAt = lastRefreshAt;
    let status = plainStatus({
      error: this.error?.kind ?? null,
      retryAt: this.error ? retryAtOf(this.error) : null,
      offline: navigator.onLine === false,
      signedIn: true,
      lastRefreshAt,
      editionAt: this.page.shown?.composedAt ?? null,
      now: Date.now(),
      instance,
      asked: this.asked,
    });
    // Without any story the empty page itself says why.
    if (!this.page.shown && status?.situation !== "offline") status = null;
    // The page has only just begun to look, and says so: no reason yet for alarm.
    if (this.isOverdue && this.overdue!.failures === 0 && !this.isCutOff) status = null;
    if (this.isCutOff || !status) this.poolChanged(); // the update control goes by it as well
    const why = { urgent: this.isCutOff, asked: this.asked };
    if (!status) return this.page.setNotice("trouble", null, why);
    const { text, action } = status.technical;
    const fix = action === "signIn" ? (): void => this.deps.onSignIn() : (): void => void this.check();
    this.page.setNotice("trouble", {
      text: status.text,
      ...(status.situation === "offline" ? {} : { helper: { text, action: action ? { label: actionLabel(action), onClick: fix } : null } }),
    }, why);
  }

  /**
   * The extension may no longer read websites (its permission was withdrawn): the
   * page works, but stories lose their pictures and summaries. Checked at the start
   * and whenever permissions change anywhere, so the message goes by itself.
   * `answered`: what came of asking the browser from here.
   */
  private async showHostAccess(answered?: boolean): Promise<void> {
    const access = this.deps.platform.hostAccess;
    if (!access) return;
    const { prefs } = this.deps.services;
    const [granted, simple] = await Promise.all([attempt("check the website permission", access.granted()), prefs.simpleMode()]);
    const s = getStrings().hostAccess;
    const why = { urgent: true, asked: answered !== undefined };
    if (granted !== false) return this.page.setNotice("pictures", null, why);
    this.page.setNotice("pictures", {
      text: simple ? s.picturesMissing : s.title,
      helper: {
        text: answered === false ? `${s.body} ${s.declined}` : s.body,
        // Straight into the request — no await before it (user-gesture rule).
        action: { label: s.grant, onClick: () => void attempt("ask for the website permission", access.request().then((ok) => this.showHostAccess(ok))) },
      },
    }, why);
  }

  // ---- what the user does ------------------------------------------------------------------------

  private open(story: StorySnapshot, url: string): void {
    const { opener } = this.deps.platform;
    if (story.kind === "article" || url !== story.url) opener.openArticle(url, { paywalled: url === story.url && story.flags?.paywalled === true });
    else opener.open(url);
    this.seen(story);
  }

  /** The user has opened a story, whichever way. */
  private seen(story: StorySnapshot): void {
    this.markRead(story.url);
    this.deps.hashtags.opened(story);
    void attempt("learn from a click", this.deps.learner.reinforce(story.topics));
  }

  private markRead(url: string): void {
    const story = this.storyOf(url);
    if (!story) return;
    this.read.add(url);
    this.page.markRead([url]);
    this.deps.pool.markRead([url, ...story.members.map((m) => m.url)]);
    void attempt("note a read story", this.history.add(story));
    this.deps.channel.post({ type: "read", url });
  }

  /** Reads from other tabs: only while nobody is looking — the page must not change by itself. */
  private takeOverReads(): void {
    if (this.readLater.size === 0) return;
    for (const url of this.readLater) this.read.add(url);
    this.page.markRead(this.readLater);
    this.readLater.clear();
  }

  private storyOf(url: string): StorySnapshot | null {
    const pages: (EditionPage | null | undefined)[] = [this.page.shown, this.current?.page];
    for (const page of pages) {
      const story = page && storiesOf(page).find((s) => s.url === url);
      if (story) return story;
    }
    return null;
  }

  /** Save a story, or no longer; its button says so already. */
  private async save(story: KnownArticle, saved: boolean): Promise<void> {
    const s = getStrings().toast;
    const first = saved && this.savedUrls.size === 0;
    const mark = (on: boolean): void => void (on ? this.savedUrls.add(story.url) : this.savedUrls.delete(story.url));
    mark(saved);
    const done = await attempt("save a story", saved ? this.saved.add(story) : this.saved.remove(story.url).then(() => true));
    if (!done) {
      // Not kept, so the button must not say it was.
      mark(!saved);
      this.page.setSaved(story.url, !saved);
      this.reading?.setSaved(story.url, !saved);
      this.toast.show(s.notKept);
    } else if (!saved) this.toast.show(s.removed);
    else if (first) this.toast.show(s.firstSaved);
  }

  private async steer(action: SteerAction, story: StorySnapshot, card: StoryCard): Promise<void> {
    const s = getStrings().toast;
    if (action === "why") return this.explainStory(story);
    if (action === "more") {
      const undo = await attempt("keep a preference", this.steering.more(story));
      if (!undo) return this.toast.show(s.notKept);
      this.toast.show(undo.topic ? format(s.moreOf, { topic: undo.topic }) : s.more, () => void attempt("undo", undo().then(() => this.toast.show(s.undone))));
      return;
    }
    // The stub first: the click is answered at once, whatever storage takes.
    let undo: Promise<Undo> | null = null;
    const back = (): void => {
      if (!card.isHidden) return;
      this.page.unhideStory(card);
      this.toast.hide();
      if (undo) void attempt("undo", undo.then((take) => take()));
    };
    this.page.hideStory(card, back);
    undo = action === "less" ? this.steering.less(story) : this.steering.block(story);
    const done = await attempt("keep a preference", undo);
    if (!card.isHidden) return; // undone already
    if (!done) {
      this.page.unhideStory(card);
      return this.toast.show(s.notKept);
    }
    if (action === "less") this.deps.hashtags.dismissed(story.url, true); // hiding an outlet says nothing about the topic
    const { topic } = done;
    const less = topic ? format(s.lessOf, { topic }) : s.less;
    this.toast.show(action === "less" ? less : format(s.blocked, { outlet: story.outlet }), back);
  }

  // ---- why a story is where it is ------------------------------------------------------------------

  /** "Why am I seeing this?" — with all numbers while "Explain the ranking" is on. */
  private explainStory(story: StorySnapshot, details = this.page.explains ? this.rankingDetails(story.url) : undefined): void {
    const top = this.page.shown?.blocks.find((b) => b.kind === "briefing")?.stories ?? [];
    this.why.open(story, top.includes(story), details);
  }

  /** The same for any article that was up for selection, on the page or not. */
  private explainArticle(url: string, title: string): void {
    const { shown } = this.page;
    const story = shown && storiesOf(shown).find((s) => s.url === url);
    const details = this.rankingDetails(url);
    if (story) this.explainStory(story, details);
    else this.why.explain(title, details);
  }

  /**
   * How an edition came about: as it was noted then, or — for the current one, made with the
   * switch off — worked out now, and said to be. Null: a past one nobody noted anything about.
   */
  private async rankingOf(page: EditionPage): Promise<RankingTable | null> {
    if (this.ranked?.page.id === page.id) return this.ranked; // what the read-outs on the page are from
    const record = await this.editions.loadExplanation(page.id);
    if (record) return { page, record, recorded: true };
    if (page.id !== this.current?.page.id) return null;
    return { page, record: (await this.explainNow()).explanation, recorded: false };
  }

  /**
   * The read-outs to draw `page` with, while "Explain the ranking" is on. Before it is drawn, so
   * that nothing on it moves later; from storage, or worked out from the pool — never the network.
   */
  private async readouts(page: EditionPage): Promise<Pick<PageState, "readouts">> {
    this.ranked = null;
    if (!this.page.explains) return {};
    this.ranked = (await attempt("work out the read-outs", this.rankingOf(page))) ?? null;
    if (!this.ranked) return { readouts: null };
    const { record, recorded } = this.ranked;
    const articles = new Map(record.articles.map((a) => [a.url, a]));
    return { readouts: new Map([...placesOf(page, record)].map(([url, place]) => [url, readoutOf(record, articles.get(url), place, recorded)])) };
  }

  private async explainNow(): ReturnType<EditionDesk["explainNow"]> {
    await this.deps.loadPool();
    return this.desk.explainNow(this.current);
  }

  private async rankingDetails(url: string): Promise<HTMLElement> {
    const page = this.page.shown;
    const ranking = page && (await this.rankingOf(page));
    if (!ranking) return noRankingPanel();
    const { record, recorded } = ranking;
    const now = recorded && page.id === this.current?.page.id ? this.explainNow() : null;
    now?.catch((err) => log.warn("couldn't work out the ranking as it would be now", String(err)));
    const known = this.deps.pool.currentItems.find((i) => i.canonicalUrl === url);
    const story = storiesOf(page).find((s) => s.url === url);
    const lang = record.articles.find((a) => a.url === url)?.lang;
    const item = known ?? (story && { ...asNewsItem(story), ...(lang ? { lang } : {}) });
    const origins = item ? await attempt("see where a story's topics come from", originsOf(this.deps.platform.storage, item)) : null;
    return rankingPanel({ url, page, record, recorded, now, origins: origins ?? null }, {
      onOpenExternal: (href) => this.deps.platform.opener.open(href),
      onArticle: (other) => this.explainArticle(other, record.articles.find((a) => a.url === other)?.title ?? other),
      onTable: () => {
        this.why.close();
        if (!this.ranking.isOpen) this.openRanking();
      },
    });
  }

  /** Where this tab stands in edition `id`. */
  private async placeIn(id: string): Promise<Place | null> {
    this.page.keepPlace();
    const own = this.page.ownPlace(id);
    return own && { edition: id, done: [], at: Date.now(), ...own };
  }

  /** "Ranking of this edition": the table of all articles that were up for selection. */
  openRanking(): void {
    const page = this.page.shown;
    const s = getStrings().ranking;
    this.ranking.open(page ? this.rankingOf(page).then((r) => r ?? s.notRecordedPast) : Promise.resolve(s.noEdition));
  }

  /** The switch was turned: the page is drawn again, with the read-outs or without — and then nothing that was noted stays. */
  async explainChanged(): Promise<void> {
    await this.redraw();
    const { shown } = this.page;
    if (shown && this.page.showsPast) await this.showEdition(shown.id, "none", await this.placeIn(shown.id));
    if (await this.explain.isOn()) return;
    await attempt("forget the explanations", this.editions.clearExplanations());
    await attempt("forget who boosted what", new BoostLog(this.deps.platform.storage).clear());
  }

  /** The video after this one among the videos, for the player's "Next video". */
  private videoAfter(item: NewsItem): NewsItem | null {
    const view = this.page.viewById("videos");
    const videos = view ? storiesIn(view).map(asNewsItem).filter((v) => this.player.canPlay(v)) : [];
    return videos[videos.findIndex((v) => v.canonicalUrl === item.canonicalUrl) + 1] ?? null;
  }

  // ---- other tabs, settings -----------------------------------------------------------------------

  /** A message this controller cares about. */
  onMessage(msg: WallMessage): void {
    switch (msg.type) {
      case "edition":
        if (document.hidden) void attempt("take over an edition", this.reconsider());
        return;
      case "read":
        this.readLater.add(msg.url);
        if (document.hidden) this.takeOverReads();
        return;
      case "dismissed":
        if (msg.dismissed) this.steering.dismissed.add(msg.url);
        else this.steering.dismissed.delete(msg.url);
        return;
      case "region":
        return this.regionChanged();
      case "startPage":
        void this.applySimpleMode();
        void this.renderWeather();
        return;
    }
  }

  /**
   * The feed changed: no edition fits it any more. Whoever changed it has cleared the
   * stored ones (`editions.clear`) — a tab that only hears of it must not: the first
   * one of the new feed may be there already.
   */
  forget(): void {
    this.player.close();
    this.current = null;
    this.prepare();
  }

  /** Say that an edition is being put together. */
  prepare(): void {
    this.page.showWaiting(daypartOf(Date.now()), true);
  }

  /** Answer something the user did elsewhere on the page. */
  answer(text: string): void {
    this.toast.show(text);
  }

  /** After the pool was rebuilt: the first edition of the new feed. */
  async composeAnew(): Promise<void> {
    this.current = await this.editions.load();
    if (this.current) await this.showCurrent("replace");
    else await this.compose("replace");
  }

  async applySimpleMode(): Promise<void> {
    const [simple, explain] = await Promise.all([this.deps.services.prefs.simpleMode(), this.explain.isOn()]);
    this.page.setSimple(simple);
    this.page.setExplain(explain && !simple);
    void this.showHostAccess(); // said differently
  }

  /** Simple mode was switched: the story menus differ, so the page is drawn again where it stands. */
  async redraw(): Promise<void> {
    await this.applySimpleMode();
    if (this.busy || this.page.showsPast) return;
    if (!this.current || !this.page.shown) return this.showEmpty(); // it offers other things
    const place = (await this.lastPlace()) ?? null;
    this.page.show(this.current.page, { ...this.pageState(place), ...(await this.readouts(this.current.page)) });
    this.poolChanged();
  }

  async renderWeather(): Promise<void> {
    const { weather } = this.deps.services;
    try {
      this.page.setWeather(await weather.glance(), weather.attributionUrl);
    } catch (err) {
      log.warn("couldn't show the weather", err); // the news matter more
    }
  }

  /** The weather was clicked: show what is stored of it. Nobody is asked. */
  private async openWeather(): Promise<void> {
    const { weather, prefs } = this.deps.services;
    const [forecast, simple] = await Promise.all([weather.forecast(), prefs.simpleMode()]);
    if (!forecast) return this.renderWeather(); // switched off in another tab, or too old by now: the glance goes too
    this.weatherDialog.open(forecast, httpUrl(weather.attributionUrl), simple);
  }
}

/** "New edition of 7:02 · 12 new stories". */
function newsNote({ composedAt }: EditionPage, count: number): Notice {
  return { text: plural(getStrings().update.newEditionNote, count, { time: formatTime(composedAt) }), line: true };
}

function after(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
