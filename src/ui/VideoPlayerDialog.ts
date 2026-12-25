import type { NewsItem, VideoInfo } from "../domain/models.js";
import type { EmbedSupport } from "../platform/video/EmbedSupport.js";
import { revalidate } from "../pipeline/VideoResolver.js";
import { getConfig, type EmbedRule } from "../config/Config.js";
import { getStrings, format, formatDuration } from "../lang/Strings.js";
import { httpUrl } from "../util/url.js";
import { el } from "./dom.js";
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
  /** The next playable video on the wall after this one, if any (outside a queue). */
  nextAfter?(item: NewsItem): NewsItem | null;
}

/**
 * The wall's video player: a modal overlay (`<dialog>` + `showModal`, so the
 * page behind is inert and focus stays inside), opened from a tile's ▶. It
 * lives outside the tile wall on purpose — tiles re-render on every score
 * update and reorder flip, and playback must survive that.
 *
 * - **What loads, and when.** Nothing from the video host before the user
 *   presses play. Then either a `<video>` for a plain file, or an iframe built
 *   here (never the provider's HTML) from the URL `VideoResolver` accepted,
 *   re-checked right before it loads, with the configured `allow`, `sandbox`
 *   and `referrerpolicy`. A player that needs a Referer first gets the target's
 *   preparation (`EmbedSupport.prepare` — the extension's tab-scoped rule).
 * - **Never a dead black box.** A spinner over the poster until the player has
 *   loaded. No load within `ui.videoPlayer.loadTimeoutMs` puts a bar with a
 *   button to the site above it, but the player goes on loading, in view and
 *   usable, and the bar goes once it is ready: on a weak computer it may just
 *   be slow. An error removes the player and says it "can't be played here",
 *   with the same button — nothing ever plays behind that message. Because a
 *   cross-origin frame can't report a refused embed (X-Frame-Options) or a
 *   player-side error, "Video not playing? Watch on …" stays visible under
 *   every video.
 * - **Watch all** (`openQueue`) plays a fixed list in order — the only case in
 *   which a video starts without its own click, because the user asked for
 *   the whole list. The rules live in `watchQueue.ts`; this class feeds it what
 *   happens and shows its state: the next title with a Stop button before each
 *   step, or a prominent "Next video" where a video's end can't be known, it
 *   failed, or it is taking long to load.
 * - **Closing** — ✕, Esc, a click on the backdrop, the browser's Back — stops
 *   playback and removes the iframe/video completely (and the Referer rule),
 *   then returns focus to the tile's ▶. `close()` is also called on logout
 *   and when the wall is rebuilt.
 */
export class VideoPlayerDialog {
  private readonly dialog: HTMLDialogElement;
  private readonly stage: HTMLElement;
  private readonly status: HTMLElement;
  private readonly statusTitle: HTMLElement;
  private readonly statusText: HTMLElement;
  private readonly statusAction: HTMLButtonElement;
  private readonly source: HTMLElement;
  private readonly title: HTMLElement;
  private readonly meta: HTMLElement;
  private readonly desc: HTMLElement;
  private readonly siteButton: HTMLButtonElement;
  private readonly postButton: HTMLButtonElement;
  private readonly nextButton: HTMLButtonElement;
  /** The queue's line between player and info: what comes next, and Stop. */
  private readonly upNext: HTMLElement;
  private readonly upNextText: HTMLElement;
  private readonly stopButton: HTMLButtonElement;
  private queue: QueueState = IDLE;
  private queueTimer: ReturnType<typeof setTimeout> | null = null;
  private item: NewsItem | null = null;
  private media: HTMLIFrameElement | HTMLVideoElement | null = null;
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

    const inner = el("div", "video-dialog__inner");
    const top = el("div", "video-dialog__top");
    this.source = el("p", "video-dialog__source");
    const close = el("button", "video-dialog__close");
    close.type = "button";
    close.setAttribute("aria-label", s.close);
    close.title = s.closeTitle;
    const cross = el("span", "", "✕");
    cross.setAttribute("aria-hidden", "true");
    close.append(cross);
    close.addEventListener("click", () => this.close());
    top.append(this.source, close);

    this.stage = el("div", "video-dialog__stage");
    this.status = el("div", "video-dialog__status");
    this.status.setAttribute("role", "status");
    const spinner = el("div", "video-dialog__spinner");
    spinner.setAttribute("aria-hidden", "true");
    this.statusTitle = el("p", "video-dialog__status-title");
    this.statusText = el("p", "video-dialog__status-text");
    this.statusAction = el("button", "btn btn--primary video-dialog__status-action");
    this.statusAction.type = "button";
    this.statusAction.addEventListener("click", () => this.leaveTo(this.item?.canonicalUrl));
    this.status.append(spinner, this.statusTitle, this.statusText, this.statusAction);
    this.stage.append(this.status);

    const info = el("div", "video-dialog__info");
    this.title = el("h2", "video-dialog__title");
    this.meta = el("p", "video-dialog__meta");
    this.desc = el("p", "video-dialog__desc");
    const actions = el("div", "video-dialog__actions");
    const help = el("p", "video-dialog__help");
    const helpLabel = el("span", "video-dialog__help-label", s.notPlaying);
    this.siteButton = el("button", "btn video-dialog__site");
    this.siteButton.type = "button";
    this.siteButton.addEventListener("click", () => this.leaveTo(this.item?.canonicalUrl));
    help.append(helpLabel, this.siteButton);
    this.postButton = el("button", "btn video-dialog__post");
    this.postButton.type = "button";
    this.postButton.addEventListener("click", () => this.leaveTo(this.item?.postUrl ?? undefined));
    this.nextButton = el("button", "btn video-dialog__next");
    this.nextButton.type = "button";
    this.nextButton.addEventListener("click", () => this.playNext());
    const right = el("div", "video-dialog__more");
    right.append(this.postButton, this.nextButton);
    actions.append(help, right);
    info.append(this.title, this.meta, this.desc, actions);

    this.upNext = el("div", "video-dialog__queue");
    this.upNext.hidden = true;
    this.upNextText = el("p", "video-dialog__queue-text");
    this.upNextText.setAttribute("role", "status");
    this.stopButton = el("button", "btn btn--primary video-dialog__queue-stop", s.queueStop);
    this.stopButton.type = "button";
    this.stopButton.addEventListener("click", () => this.advance({ type: "stop" }));
    this.upNext.append(this.upNextText, this.stopButton);

    inner.append(top, this.stage, this.upNext, info);
    this.dialog.append(inner);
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

  /** Whether `item`'s video can play here (see `TileActions.canPlay`). */
  canPlay(item: NewsItem): boolean {
    const video = item.video;
    if (!video) return false;
    const ok = revalidate(video);
    if (!ok) return false;
    return ok.rule === null || this.opts.embeds.canEmbed(ok.rule);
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
      if (this.backPending) this.pushAfterBack = true;
      else this.pushHistory();
    }
  }

  /** Feed the queue an event and do what its new state asks for. */
  private advance(event: QueueEvent): void {
    const before = this.queue;
    const after = (this.queue = queueStep(before, event));
    if (after === before) return;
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

  /** The queue's line under the player, and the "Next video" button. */
  private renderQueue(): void {
    const s = getStrings().video;
    const q = this.queue;
    const next = upNextOf(q);
    this.upNext.hidden = q.phase === "idle";
    this.upNext.dataset["phase"] = q.phase;
    if (q.phase !== "idle") {
      const position = format(s.queuePosition, { number: q.index + 1, total: q.items.length });
      this.upNextText.textContent =
        q.phase === "announcing" && next ? format(s.queueUpNext, { title: next.title }) : position;
    }
    const target = next ?? (q.phase === "idle" && this.item ? (this.opts.nextAfter?.(this.item) ?? null) : null);
    this.nextButton.textContent = `${s.next} ›`;
    this.nextButton.hidden = target === null;
    // The only way on when the end of this video can't be known.
    this.nextButton.classList.toggle("btn--primary", next !== null && q.phase === "playing" && q.manual);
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
    this.pushAfterBack = false;
    if (this.historyPushed) this.popHistory();
    this.restoreFocus();
  }

  /** `chosen`: the user picked this video, so it counts as opening the story. */
  private play(item: NewsItem, chosen = true): void {
    this.teardown();
    this.item = item;
    const session = this.session;
    const video = item.video!;
    this.renderInfo(item, video);
    if (chosen) this.opts.onOpen(item);

    const checked = revalidate(video);
    if (!checked) {
      this.fail();
      return;
    }
    this.setAspect(video);
    this.stage.style.backgroundImage = posterCss(video.poster ?? item.imageUrl);
    this.showLoading();
    this.armTimeout(session);

    if (video.kind === "file") {
      this.mount(this.buildVideo(checked.src, video, session));
      return;
    }
    const rule = checked.rule!;
    if (!this.opts.embeds.canEmbed(rule)) {
      this.fail();
      return;
    }
    void this.opts.embeds.prepare(rule).then((ready) => {
      if (session !== this.session) return; // closed or switched meanwhile
      if (!ready) {
        this.fail();
        return;
      }
      this.mount(this.buildFrame(checked.src, rule, session));
    });
  }

  private buildFrame(src: string, rule: EmbedRule, session: number): HTMLIFrameElement {
    const cfg = getConfig().ui.videoPlayer;
    const anyHost = rule.hosts.includes("*"); // a host nobody vetted: tighter
    const frame = document.createElement("iframe");
    frame.className = "video-dialog__media";
    frame.setAttribute("allow", anyHost ? cfg.anyHostIframeAllow : cfg.iframeAllow);
    frame.setAttribute("allowfullscreen", "");
    frame.setAttribute("sandbox", anyHost ? cfg.anyHostIframeSandbox : cfg.iframeSandbox);
    frame.setAttribute("referrerpolicy", cfg.referrerPolicy);
    frame.setAttribute("title", this.item?.title ?? getStrings().video.dialogLabel);
    frame.addEventListener("load", () => {
      if (session === this.session) this.loaded();
    });
    frame.src = src;
    return frame;
  }

  private buildVideo(src: string, video: VideoInfo, session: number): HTMLVideoElement {
    const el = document.createElement("video");
    el.className = "video-dialog__media";
    el.controls = true;
    el.autoplay = true;
    el.playsInline = true;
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
    el.addEventListener("error", () => {
      if (session === this.session) this.fail();
    });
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
    this.stage.dataset["state"] = "idle";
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
    this.timer = setTimeout(() => {
      if (session === this.session && this.stage.dataset["state"] === "loading") {
        log.info("player is taking long", { url: this.item?.canonicalUrl });
        this.offerSite("slow");
        this.advance({ type: "slow" });
      }
    }, getConfig().ui.videoPlayer.loadTimeoutMs);
  }

  private showLoading(): void {
    this.stage.dataset["state"] = "loading";
    this.statusTitle.textContent = getStrings().video.loading;
    this.statusText.textContent = "";
    this.statusAction.hidden = true;
  }

  private loaded(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.stage.dataset["state"] = "playing";
    this.advance({ type: "loaded" });
  }

  /** The video can't be shown here: say so over the stage, offer the site. */
  private fail(): void {
    this.session++; // a player still being prepared must not start behind the message
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.dropMedia();
    this.offerSite("failed");
    void this.opts.embeds.release();
    this.advance({ type: "failed" });
  }

  /** The way to the site: in a bar while the player is still loading, or instead of it. */
  private offerSite(state: "slow" | "failed"): void {
    const s = getStrings().video;
    const site = this.siteName();
    this.stage.dataset["state"] = state;
    this.statusTitle.textContent = state === "slow" ? s.slowTitle : s.failedTitle;
    this.statusText.textContent = format(state === "slow" ? s.slowText : s.failedText, { site });
    this.statusAction.textContent = format(s.openOnSite, { site });
    this.statusAction.hidden = false;
  }

  private renderInfo(item: NewsItem, video: VideoInfo): void {
    const s = getStrings().video;
    const site = this.siteName(item);
    this.source.textContent = video.provider && video.provider !== item.outletDomain
      ? `${item.outletDomain} · ${video.provider}`
      : item.outletDomain;
    this.title.textContent = item.title;
    this.meta.textContent = video.durationSec > 0 ? formatDuration(video.durationSec) : "";
    this.meta.hidden = !this.meta.textContent;
    this.desc.textContent = item.description;
    this.desc.hidden = !item.description.trim();
    // A native video's page *is* the post: one button, labelled as the post.
    const ownPage = item.postUrl !== null && item.postUrl === item.canonicalUrl;
    this.siteButton.textContent = `${ownPage ? s.viewPost : format(s.openOnSite, { site })} ↗`;
    this.postButton.textContent = `${s.viewPost} ↗`;
    this.postButton.hidden = ownPage || !item.postUrl || !httpUrl(item.postUrl);
    this.renderQueue();
  }

  private siteName(item: NewsItem | null = this.item): string {
    return item?.video?.provider || item?.outletDomain || "";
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

  /** "Watch on …" / "View post": stop here first, then leave through the Opener. */
  private leaveTo(url: string | undefined): void {
    const href = url ? httpUrl(url) : null;
    if (!href) return;
    this.close();
    this.opts.onOpenExternal(href);
  }

  /** Back to where the user was: the ▶ they pressed (found again if its tile re-rendered). */
  private restoreFocus(): void {
    let target: HTMLElement | null = this.returnFocus?.isConnected ? this.returnFocus : null;
    if (!target && this.returnFocusUrl) {
      for (const tile of document.querySelectorAll<HTMLElement>(".tile[data-url]")) {
        if (tile.dataset["url"] !== this.returnFocusUrl) continue;
        target = tile.querySelector<HTMLElement>(".tile__play") ?? tile;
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
