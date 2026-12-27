import type { NewsItem, VideoInfo } from "../domain/models.js";
import type { EmbedSupport } from "../platform/video/EmbedSupport.js";
import { playableSources, type PlayableSource } from "../pipeline/VideoResolver.js";
import { getConfig, type EmbedRule } from "../config/Config.js";
import { getStrings, format, formatDuration } from "../lang/Strings.js";
import { httpUrl } from "../util/url.js";
import { button, el } from "./dom.js";
import { icon } from "./icons.js";
import { IDLE, currentOf, queueStep, upNextOf, type QueueEvent, type QueueState } from "./watchQueue.js";
import { createLogger } from "../util/log.js";

const log = createLogger("player");

/** The history entry the open player pushes, so the browser's Back closes it. */
const HISTORY_MARK = "fediVideoPlayer";

/** The slice of the Navigation API used here (absent before Firefox 147). */
interface NavigationLike {
  back(): { committed: Promise<unknown>; finished: Promise<unknown> };
}

export interface VideoPlayerOptions {
  /** What provider iframes can do on this target (Referer rule, Android). */
  embeds: EmbedSupport;
  /** Leave the app for a URL — through the platform `Opener`, never `window.open`. */
  onOpenExternal(url: string): void;
  /** A video started in the player (also via "Next video") — counts as opening it. */
  onOpen(item: NewsItem): void;
  /** A video started, also as the next one of a queue: the story has been seen. */
  onStart?(item: NewsItem): void;
  /** "Save" in the player; without it there is no such button. */
  save?: { has(item: NewsItem): boolean; set(item: NewsItem, saved: boolean): void };
  /** The player has taken the screen, or given it back. */
  onShown?(shown: boolean): void;
  /** The next playable video after this one, if any (outside a queue). */
  nextAfter?(item: NewsItem): NewsItem | null;
}

/**
 * The page's video player: a modal overlay (`<dialog>` + `showModal`, so the
 * page behind is inert and focus stays inside), opened from a story. It lives
 * outside the edition on purpose: another one may be drawn while it plays.
 *
 * - **What loads, and when.** Nothing from the video host before the user
 *   presses play. Then either a `<video>` for a plain file, or an iframe built
 *   here (never the provider's HTML) from the URL `VideoResolver` accepted,
 *   re-checked right before it loads, with the configured `allow`, `sandbox`
 *   and `referrerpolicy`. A player that needs a Referer first gets the target's
 *   preparation (`EmbedSupport.prepare` — the extension's tab-scoped rule).
 * - **Never a dead black box.** A word over the poster until the player has
 *   loaded. No load within `ui.videoPlayer.loadTimeoutMs` offers the site in the
 *   line below, but the player goes on loading, in view and usable: on a weak
 *   computer it may just be slow. A file that fails gives way to the next place
 *   the video is known to play (`VideoInfo.fallbacks`); when none is left the
 *   player is removed and it says that it "can't be played here", with the same
 *   button — nothing ever plays behind that message. Because a cross-origin frame can't report a refused embed
 *   (X-Frame-Options) or a player-side error, "Video not playing? Watch on …"
 *   stays below a provider's player also once that has loaded.
 * - **Watch all** (`openQueue`) plays a fixed list in order — the only case in
 *   which a video starts without its own click, because the user asked for
 *   the whole list. The rules live in `watchQueue.ts`; this class feeds it what
 *   happens and shows its state: between two videos the next title in place of
 *   the picture, with "Stop" and "Watch now", or a prominent "Next video" where a video's end can't be known, it
 *   failed, or it is taking long to load.
 * - **Closing** — "Close", Esc, the browser's Back — stops
 *   playback and removes the iframe/video completely (and the Referer rule),
 *   then returns focus to the story. `close()` is also called on logout
 *   and when the pool is rebuilt.
 */
export class VideoPlayerDialog {
  private readonly dialog: HTMLDialogElement;
  private readonly stage: HTMLElement;
  private readonly status: HTMLElement;
  private readonly statusTitle: HTMLElement;
  private readonly statusText: HTMLElement;
  private readonly statusAction: HTMLButtonElement;
  private readonly title: HTMLElement;
  private readonly meta: HTMLElement;
  private readonly siteButton: HTMLButtonElement;
  private readonly nextTitle: HTMLElement;
  private readonly nextButton: HTMLButtonElement;
  private readonly saveButton: HTMLButtonElement;
  /** "Video 2 of 5" under the picture, or that this was the last one. */
  private readonly queueLine: HTMLElement;
  /** The way to the site, next to it. */
  private readonly help: HTMLElement;
  /** Between two videos: what comes, instead of the picture. */
  private readonly gap: HTMLElement;
  private readonly gapTitle: HTMLElement;
  private readonly stopButton: HTMLButtonElement;
  private queue: QueueState = IDLE;
  /** The queue has just played to its end. */
  private queueDone = false;
  private queueTimer: ReturnType<typeof setTimeout> | null = null;
  private item: NewsItem | null = null;
  private media: HTMLIFrameElement | HTMLVideoElement | null = null;
  /** Where the video on the stage comes from, and what to try if that fails. */
  private source: PlayableSource | null = null;
  private others: PlayableSource[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** Bumped on every load/teardown, so a late async step of an old video does nothing. */
  private session = 0;
  private returnFocusUrl: string | null = null;
  private returnFocus: HTMLElement | null = null;
  private historyPushed = false;
  /** `close()` went back in history and that traversal hasn't landed yet. */
  private backPending = false;
  /** Opened again while that traversal was pending: push once it has landed. */
  private pushAfterBack = false;

  constructor(root: HTMLElement, private readonly opts: VideoPlayerOptions) {
    const s = getStrings().video;
    this.dialog = el("dialog", "video-dialog");
    this.dialog.setAttribute("aria-label", s.dialogLabel);

    this.stage = el("div", "video-dialog__stage");
    this.status = el("div", "video-dialog__status");
    this.status.setAttribute("role", "status");
    this.statusTitle = el("p", "video-dialog__status-title");
    this.statusText = el("p", "video-dialog__status-text");
    this.statusAction = button("btn btn--main video-dialog__status-action", "", () => this.leaveTo(this.item?.canonicalUrl));
    this.status.append(this.statusTitle, this.statusText, this.statusAction);
    this.gap = el("div", "video-dialog__gap");
    this.gap.hidden = true;
    this.gapTitle = el("h3", "video-dialog__gap-title");
    this.gapTitle.setAttribute("role", "status");
    this.stopButton = button("btn btn--main btn--big video-dialog__queue-stop", s.queueStop, () => this.advance({ type: "stop" }));
    const answers = el("div", "video-dialog__gap-actions");
    answers.append(this.stopButton, button("btn btn--big video-dialog__queue-now", s.queueNow, () => this.advance({ type: "next" })));
    this.gap.append(el("p", "", s.queueGapTitle), this.gapTitle, answers);
    this.stage.append(this.status, this.gap);

    // The line under the picture is always there, so the picture never moves:
    // the queue's announcements, and the way to the site.
    const below = el("div", "video-dialog__below");
    this.queueLine = el("p", "video-dialog__queue");
    this.queueLine.setAttribute("role", "status");
    this.help = el("p", "video-dialog__help");
    this.siteButton = button("btn video-dialog__site", "", () => this.leaveTo(this.item?.canonicalUrl));
    this.help.append(el("span", "video-dialog__help-label", s.notPlaying), this.siteButton);
    below.append(this.queueLine, this.help);

    const side = el("div", "video-dialog__side");
    const close = button("btn btn--main btn--big video-dialog__close", "", () => this.close());
    close.append(icon("close"), s.close);
    this.title = el("h2", "video-dialog__title");
    this.meta = el("p", "video-dialog__meta");
    const actions = el("div", "video-dialog__actions");
    this.nextTitle = el("p", "video-dialog__next-title");
    this.nextButton = button("btn video-dialog__next", "", () => this.playNext());
    this.nextButton.append(icon("next"), s.next);
    const full = button("btn video-dialog__full", "", () => void this.stage.requestFullscreen().catch(() => undefined));
    full.append(icon("full"), s.fullscreen);
    // Where the page is an app its window is the screen already, and the player has all of it.
    full.hidden = !document.fullscreenEnabled || opts.embeds.isApp === true;
    this.saveButton = button("btn video-dialog__save", "", () => {
      const { item } = this;
      if (!item) return;
      opts.save?.set(item, !opts.save.has(item));
      this.renderSave(item);
    });
    actions.append(this.nextTitle, this.nextButton, full, this.saveButton);
    side.append(close, this.title, this.meta, actions);
    this.dialog.append(this.stage, side, below);
    root.appendChild(this.dialog);

    // Esc: close ourselves (and tear down), rather than the bare dialog close.
    this.dialog.addEventListener("cancel", (e) => {
      e.preventDefault();
      this.close();
    });
    // The browser may close a <dialog> without a (cancelable) `cancel` first.
    this.dialog.addEventListener("close", () => {
      if (this.item && !this.dialog.open) this.close();
    });
    // A click on the backdrop closes — one that started there: dragging a
    // slider or selecting text out of the dialog ends in a `click` on it too.
    // Nor the second half of a double click on the ▶ that opened the player.
    let pressedBackdrop = false;
    this.dialog.addEventListener("mousedown", (e) => {
      pressedBackdrop = this.onBackdrop(e);
    });
    this.dialog.addEventListener("click", (e) => {
      if (pressedBackdrop && this.onBackdrop(e) && e.detail <= 1) this.close();
      pressedBackdrop = false;
    });
    window.addEventListener("popstate", () => {
      if (this.backPending) {
        this.backLanded();
        return;
      }
      if (!this.historyPushed) return;
      // Still on the player's entry: this is the late echo of an earlier step
      // back (it can come after `popHistory` heard of it and pushed again).
      if (onPlayerEntry()) return;
      this.historyPushed = false; // the entry is already gone: don't go back again
      this.close();
    });
    // Leaving the page (tab closed, reload, navigation): stop and release the
    // Referer rule; a page restored from the back-forward cache starts closed.
    window.addEventListener("pagehide", () => {
      this.advance({ type: "stop" });
      this.teardown();
    });
    window.addEventListener("pageshow", (e) => {
      if (e.persisted && this.dialog.open) this.close();
    });
  }

  /** Whether `item`'s video can play here. */
  canPlay(item: NewsItem): boolean {
    return this.sourcesOf(item).length > 0;
  }

  /** Where `item`'s video plays on this target — checked anew each time, so right before it loads. */
  private sourcesOf(item: NewsItem): PlayableSource[] {
    if (!item.video) return [];
    return playableSources(item.video).filter(({ rule }) => rule === null || this.opts.embeds.canEmbed(rule));
  }

  /** The dialog itself, for whoever arranges the page. */
  get element(): HTMLElement {
    return this.dialog;
  }

  get isOpen(): boolean {
    return this.dialog.open;
  }

  /** Open the player on `item` and start its video. */
  open(item: NewsItem): void {
    this.advance({ type: "stop" }); // choosing one video ends a queue
    this.show(item);
    this.play(item);
  }

  /**
   * "Watch all": play these videos in order, once (those that can't play here
   * are left out). Call it only from a click. Returns how many there are; with
   * none the player stays closed.
   */
  openQueue(items: readonly NewsItem[]): number {
    this.advance({ type: "start", items: items.filter((i) => this.canPlay(i)) });
    return this.queue.phase === "idle" ? 0 : this.queue.items.length;
  }

  private show(item: NewsItem): void {
    if (!this.dialog.open) {
      const active = document.activeElement;
      this.returnFocus = active instanceof HTMLElement && active !== document.body ? active : null;
      this.returnFocusUrl = item.canonicalUrl;
      this.dialog.showModal();
      this.opts.onShown?.(true);
      if (this.backPending) this.pushAfterBack = true;
      else this.pushHistory();
    }
  }

  /** Feed the queue an event and do what its new state asks for. */
  private advance(event: QueueEvent): void {
    const before = this.queue;
    const after = (this.queue = queueStep(before, event));
    if (after === before) return;
    this.queueDone = event.type === "ended" && after.phase === "idle";
    if (this.queueTimer) clearTimeout(this.queueTimer);
    this.queueTimer = null;
    if (after.phase === "announcing") {
      // The Stop button must be visible, which it isn't behind a full-screen video.
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
      this.queueTimer = setTimeout(() => this.advance({ type: "elapsed", now: after.until }), Math.max(0, after.until - Date.now()));
    }
    const item = currentOf(after);
    const starts = event.type === "start" || event.type === "elapsed" || event.type === "next";
    if (item && starts) {
      this.show(item);
      this.returnFocusUrl = item.canonicalUrl;
      // Not `onOpen`: the list was chosen, not this story, so it teaches nothing about interests.
      this.play(item, event.type === "next");
    }
    this.renderQueue();
  }

  /** Where the queue is: the line under the picture, what comes next, and the "Next video" button. */
  private renderQueue(): void {
    const s = getStrings().video;
    const q = this.queue;
    const next = upNextOf(q);
    const position = q.phase === "idle" ? "" : format(s.queuePosition, { number: q.index + 1, total: q.items.length });
    this.queueLine.textContent = this.queueDone ? s.queueDone : position;
    this.queueLine.dataset["phase"] = q.phase;
    const between = q.phase === "announcing" && next !== null;
    if (between !== !this.gap.hidden) {
      const hadFocus = this.gap.contains(document.activeElement);
      this.gapTitle.textContent = between ? next.title : "";
      this.gap.hidden = !between;
      if (between) this.stopButton.focus();
      else if (hadFocus) this.dialog.querySelector<HTMLElement>(".video-dialog__close")?.focus();
    }
    this.syncHelp();
    const target = next ?? (q.phase === "idle" && this.item ? (this.opts.nextAfter?.(this.item) ?? null) : null);
    this.nextButton.hidden = target === null;
    this.nextTitle.textContent = target ? format(s.upNext, { title: target.title }) : s.last;
    // The only way on when the end of this video can't be known.
    this.nextButton.classList.toggle("btn--main", next !== null && q.phase === "playing" && q.manual);
  }

  /**
   * The way to the site is offered when a video takes long, and stays below a
   * provider's player, whose troubles nobody can see from here. A file tells: once
   * it plays there is nothing to offer. (Failed, the button is in the picture.)
   */
  private syncHelp(): void {
    const state = this.stage.dataset["state"];
    const plays = state === "playing" && this.source !== null && this.source.rule !== null;
    this.help.hidden = this.queue.phase === "announcing" || !(state === "slow" || plays);
  }

  private setState(state: "idle" | "loading" | "slow" | "playing" | "failed"): void {
    this.stage.dataset["state"] = state;
    this.syncHelp();
  }

  /** Whether a mouse event hit the backdrop: the dialog element, outside its box. */
  private onBackdrop(e: MouseEvent): boolean {
    if (e.target !== this.dialog) return false;
    const box = this.dialog.getBoundingClientRect();
    return e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom;
  }

  /** A history entry for the open player, so the browser's (or Android's) Back closes it. */
  private pushHistory(): void {
    // Already on such an entry (the page was reloaded with the player open).
    if (onPlayerEntry()) {
      this.historyPushed = true;
      return;
    }
    try {
      history.pushState({ [HISTORY_MARK]: true }, "");
      this.historyPushed = true;
    } catch {
      this.historyPushed = false; // e.g. a sandboxed context: Back just won't close it
    }
  }

  /**
   * Leave the player's history entry. A player can add entries of its own
   * (`pushState` inside the frame), which Chromium keeps after the frame is
   * gone: a plain `history.back()` would only step over one of those and leave
   * ours behind. The Navigation API steps by *this* page's entries. Without it
   * (Firefox before 147) `history.back()` does: Firefox drops a removed frame's
   * entries itself.
   */
  private popHistory(): void {
    this.historyPushed = false;
    this.backPending = true;
    const nav = (window as { navigation?: NavigationLike }).navigation;
    if (!nav) {
      history.back();
      return;
    }
    const { committed, finished } = nav.back();
    committed.catch(() => undefined);
    // Normally `popstate` came first; a refused traversal must not leave us waiting.
    const settled = (): void => {
      if (this.backPending) this.backLanded();
    };
    finished.then(settled, settled);
  }

  /** The step back from `popHistory` is done: push again if the player was reopened meanwhile. */
  private backLanded(): void {
    this.backPending = false;
    if (this.pushAfterBack && this.dialog.open) this.pushHistory();
    this.pushAfterBack = false;
  }

  /** Stop playback, remove the player, close the dialog and give focus back. */
  close(): void {
    const wasOpen = this.item !== null;
    this.advance({ type: "stop" });
    this.teardown();
    this.item = null;
    if (!wasOpen) return;
    this.dialog.close();
    this.opts.onShown?.(false);
    this.pushAfterBack = false;
    if (this.historyPushed) this.popHistory();
    this.restoreFocus();
  }

  /** `chosen`: the user picked this video, so it counts as opening the story. */
  private play(item: NewsItem, chosen = true): void {
    this.teardown();
    this.item = item;
    const video = item.video!;
    this.renderInfo(item, video);
    if (chosen) this.opts.onOpen(item);
    this.opts.onStart?.(item);

    this.setAspect(video);
    this.stage.style.backgroundImage = posterCss(video.poster ?? item.imageUrl);
    this.others = this.sourcesOf(item);
    this.tryNext(item, video);
  }

  /** Load the video from the next place it may play from; none is left: say so. */
  private tryNext(item: NewsItem, video: VideoInfo): void {
    const source = this.others.shift();
    if (!source) {
      this.fail();
      return;
    }
    const session = ++this.session; // whatever the one before still reports is void
    this.dropMedia();
    this.source = source;
    this.renderSite(item);
    this.showLoading();
    this.armTimeout(session);
    const failed = (): void => {
      if (session !== this.session) return; // closed or switched meanwhile
      log.info("a source failed", { url: item.canonicalUrl, left: this.others.length });
      this.tryNext(item, video);
    };
    const { src, rule } = source;
    if (rule === null) {
      this.mount(this.buildVideo(src, video, session, failed));
      return;
    }
    void this.opts.embeds.prepare(rule).then((ready) => {
      if (!ready) failed();
      else if (session === this.session) this.mount(this.buildFrame(src, rule, session));
    });
  }

  private buildFrame(src: string, rule: EmbedRule, session: number): HTMLIFrameElement {
    const cfg = getConfig().ui.videoPlayer;
    const anyHost = rule.hosts.includes("*"); // a host nobody vetted: tighter
    const isApp = this.opts.embeds.isApp === true; // a pop-up would replace the app: tighter still
    const frame = document.createElement("iframe");
    frame.className = "video-dialog__media";
    frame.setAttribute("allow", isApp ? cfg.appIframeAllow : anyHost ? cfg.anyHostIframeAllow : cfg.iframeAllow);
    if (!isApp) frame.setAttribute("allowfullscreen", "");
    frame.setAttribute("sandbox", isApp ? cfg.appIframeSandbox : anyHost ? cfg.anyHostIframeSandbox : cfg.iframeSandbox);
    frame.setAttribute("referrerpolicy", cfg.referrerPolicy);
    frame.setAttribute("title", this.item?.title ?? getStrings().video.dialogLabel);
    frame.addEventListener("load", () => {
      if (session === this.session) this.loaded();
    });
    frame.src = src;
    return frame;
  }

  private buildVideo(src: string, video: VideoInfo, session: number, failed: () => void): HTMLVideoElement {
    const el = document.createElement("video");
    el.className = "video-dialog__media";
    el.controls = true;
    el.autoplay = true;
    el.playsInline = true;
    if (this.opts.embeds.isApp) el.setAttribute("controlslist", "nofullscreen nodownload"); // buttons that would do nothing
    el.preload = "auto";
    if (video.loop) {
      el.loop = true;
      el.muted = true;
    }
    const poster = video.poster ? httpUrl(video.poster) : null;
    if (poster) el.poster = poster;
    el.addEventListener("loadeddata", () => {
      if (session === this.session) this.loaded();
    });
    el.addEventListener("error", failed);
    el.addEventListener("ended", () => {
      const { queueGapMs: gapMs } = getConfig().ui.videoPlayer;
      if (session === this.session) this.advance({ type: "ended", now: Date.now(), gapMs });
    });
    el.addEventListener("play", () => {
      if (session === this.session) this.advance({ type: "resumed" });
    });
    el.src = src;
    return el;
  }

  private mount(media: HTMLIFrameElement | HTMLVideoElement): void {
    this.media = media;
    this.stage.prepend(media);
  }

  /** Remove the current player for good: stop the file's download, drop the frame, release the rule. */
  private teardown(): void {
    this.session++;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.dropMedia();
    this.source = null;
    this.others = [];
    this.setState("idle");
    void this.opts.embeds.release();
  }

  /** Stop and remove the `<video>` / iframe (a removed iframe's page is unloaded). */
  private dropMedia(): void {
    const media = this.media;
    this.media = null;
    if (media instanceof HTMLVideoElement) {
      media.pause();
      media.removeAttribute("src");
      media.load(); // aborts the pending download
    } else if (media) {
      media.src = "about:blank";
    }
    media?.remove();
  }

  private armTimeout(session: number): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      if (session === this.session && this.stage.dataset["state"] === "loading") {
        log.info("player is taking long", { url: this.item?.canonicalUrl });
        this.setState("slow");
        this.advance({ type: "slow" });
      }
    }, getConfig().ui.videoPlayer.loadTimeoutMs);
  }

  private showLoading(): void {
    this.setState("loading");
    this.statusTitle.textContent = getStrings().video.loading;
    this.statusText.textContent = "";
    this.statusAction.hidden = true;
  }

  private loaded(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.setState("playing");
    // The item may be a file and play from a provider after all, whose end nobody can know.
    this.advance({ type: "loaded", ...(this.source?.rule ? { manual: true } : {}) });
  }

  /** The video can't be shown here: say so over the stage, offer the site. */
  private fail(): void {
    this.session++; // a player still being prepared must not start behind the message
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.dropMedia();
    const s = getStrings().video;
    const site = this.siteName();
    this.setState("failed");
    this.statusTitle.textContent = s.failedTitle;
    this.statusText.textContent = format(s.failedText, { site });
    this.statusAction.textContent = format(s.openOnSite, { site });
    this.statusAction.hidden = false;
    void this.opts.embeds.release();
    this.advance({ type: "failed" });
  }

  private renderInfo(item: NewsItem, video: VideoInfo): void {
    const s = getStrings().video;
    this.title.textContent = item.title;
    const length = video.durationSec > 0 ? format(s.minutes, { duration: formatDuration(video.durationSec) }) : "";
    const outlet = item.outletName ?? item.outletDomain;
    this.meta.textContent = length ? `${outlet} · ${length}` : outlet;
    this.renderSite(item);
    this.renderSave(item);
    this.renderQueue();
  }

  /** The way to the site, by the name of whoever plays the video now. */
  private renderSite(item: NewsItem): void {
    const s = getStrings().video;
    // A native video's page *is* the post: one button, labelled as the post.
    const ownPage = item.postUrl !== null && item.postUrl === item.canonicalUrl;
    this.siteButton.replaceChildren(ownPage ? s.viewPost : format(s.openOnSite, { site: this.siteName(item) }), icon("out", true));
  }

  private renderSave(item: NewsItem): void {
    const s = getStrings().story;
    const { save } = this.opts;
    this.saveButton.hidden = !save;
    if (!save) return;
    const saved = save.has(item);
    this.saveButton.classList.toggle("is-saved", saved);
    this.saveButton.setAttribute("aria-pressed", String(saved));
    this.saveButton.replaceChildren(icon("save"), saved ? s.saved : s.save);
  }

  private siteName(item: NewsItem | null = this.item): string {
    const provider = this.source?.provider ?? item?.video?.provider ?? "";
    // Without a name of its own a provider is a host ("ndr.de"): then the outlet's name says more.
    const named = provider !== "" && !provider.includes(".");
    return (named ? provider : item?.outletName) || provider || item?.outletDomain || "";
  }

  /** Aspect ratio from the video's size (clamped), or the default. */
  private setAspect(video: VideoInfo): void {
    const { defaultAspect, minAspect, maxAspect } = getConfig().ui.videoPlayer;
    const raw = video.width > 0 && video.height > 0 ? video.width / video.height : defaultAspect;
    const aspect = Math.min(maxAspect, Math.max(minAspect, raw));
    this.stage.style.setProperty("--video-aspect", String(aspect));
  }

  private playNext(): void {
    if (this.queue.phase !== "idle") {
      this.advance({ type: "next" });
      return;
    }
    const current = this.item;
    const next = current ? this.opts.nextAfter?.(current) : null;
    if (!next) return;
    this.returnFocusUrl = next.canonicalUrl;
    this.returnFocus = null;
    this.play(next);
  }

  /** "Watch on …": stop here first, then leave through the Opener. */
  private leaveTo(url: string | undefined): void {
    const href = url ? httpUrl(url) : null;
    if (!href) return;
    this.close();
    this.opts.onOpenExternal(href);
  }

  /** Back to where the user was: the link or button they pressed (or the story's headline, if that is gone). */
  private restoreFocus(): void {
    let target: HTMLElement | null = this.returnFocus?.isConnected ? this.returnFocus : null;
    if (!target && this.returnFocusUrl) {
      for (const story of document.querySelectorAll<HTMLElement>(".story[data-url]")) {
        if (story.dataset["url"] !== this.returnFocusUrl || story.offsetParent === null) continue;
        target = story.querySelector<HTMLElement>(".title a");
        break;
      }
    }
    this.returnFocus = null;
    this.returnFocusUrl = null;
    target?.focus({ preventScroll: true });
  }
}

/** Whether the page is on the history entry an open player pushed. */
function onPlayerEntry(): boolean {
  return Boolean((history.state as Record<string, unknown> | null)?.[HISTORY_MARK]);
}

/** A poster for the stage background via CSSOM-safe quoting (http/https only). */
function posterCss(url: string | null): string {
  const href = url ? httpUrl(url) : null;
  return href ? `url("${href.replace(/["\\]/g, "\\$&")}")` : "";
}
