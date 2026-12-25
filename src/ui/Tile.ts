import type { NewsItem } from "../domain/models.js";
import type { TopicId } from "../domain/taxonomy.js";
import { escapeHtml, httpUrl } from "../util/url.js";
import { getConfig } from "../config/Config.js";
import { getStrings, format, formatDuration, formatPercent } from "../lang/Strings.js";
import { topicLabel } from "../topics/TagNormalizer.js";

/**
 * Actions a tile can raise. The Dashboard supplies these and owns the wall
 * mutation + store writes, so the `ui` layer never reaches into `topics`/storage
 * directly (mirrors how `InterestsDialog` is wired through callbacks).
 */
export interface TileActions {
  /** Tile opened (clicked) — positive interest reinforcement. */
  onOpen(item: NewsItem): void;
  /**
   * Whether the item's video can play in the wall's own player on this target
   * (it has one, it still passes the allowlist, and the target can show it).
   */
  canPlay(item: NewsItem): boolean;
  /** Play the item's video in the player — counts as opening it. */
  onPlay(item: NewsItem): void;
  /**
   * Send a URL out of the app (the article, or the originating post). Routed
   * through the `Opener` seam rather than `window.open`, because on Android a
   * WebView navigation would tear the running app down; there it is a Custom Tab.
   */
  onOpenExternal(url: string): void;
  /** "Not interested" on the whole tile — devalue all its topics + remove it. */
  onNotInterested(item: NewsItem): void;
  /** "Not interested" in one specific topic from the dropdown. */
  onNotInterestedTopic(item: NewsItem, topic: TopicId): void;
  /** Reset the topic suppressing this tile back to neutral (interest badge). */
  onResetTopic(item: NewsItem, topic: TopicId): void;
  /** Block the tile's outlet entirely (by domain). */
  onBlockOutlet(item: NewsItem): void;
}

/**
 * One tile in the wall. Owns its DOM node and upgrades in place (never a node
 * replacement), so enrichment/score landing later doesn't disturb the layout.
 *
 * On hover it reveals a "Not interested" split-button: the main part devalues
 * every topic on the item, the caret opens a dropdown to devalue a single topic
 * or block the outlet. The dropdown is rendered into `document.body` so the
 * tile's `overflow:hidden` + hover `transform` can't clip or mis-place it.
 */
export class Tile {
  readonly element: HTMLElement;
  private menu: HTMLElement | null = null;
  private readonly onDocPointer = (e: Event): void => {
    if (this.menu && !this.menu.contains(e.target as Node)) this.closeMenu();
  };
  private readonly onKey = (e: KeyboardEvent): void => {
    if (e.key === "Escape") this.closeMenu();
  };
  private readonly onReflow = (): void => this.closeMenu();

  constructor(
    private item: NewsItem,
    private readonly actions: TileActions,
  ) {
    this.element = document.createElement("article");
    this.element.className = "tile";
    this.render();
  }

  update(item: NewsItem): void {
    this.item = item;
    this.render();
  }

  /** The item this tile currently displays (read by the wall for flip-swaps). */
  get newsItem(): NewsItem {
    return this.item;
  }

  private render(): void {
    const { title, description, outletDomain, topics, imageUrl, kind, postUrl, popularity } =
      this.item;
    const s = getStrings().tile;
    const topicChips = topics
      .map((t) => `<span class="tile__topic">${escapeHtml(topicLabel(t))}</span>`)
      .join("");
    const postHref = postUrl ? httpUrl(postUrl) : null;
    // A plain link (no new-window target): clicks go through the Opener seam below.
    const postLink = postHref
      ? `<a class="tile__post" href="${escapeHtml(postHref)}">${escapeHtml(s.viewPost)} &#8599;</a>`
      : "";
    // The headline is a real link, so the story can be reached with the keyboard
    // and opened in a background tab; a plain click still goes through the seam.
    const storyHref = httpUrl(this.item.canonicalUrl);
    const headline = storyHref
      ? `<a class="tile__link" href="${escapeHtml(storyHref)}">${escapeHtml(title)}</a>`
      : escapeHtml(title);
    const desc = description.trim()
      ? `<p class="tile__desc">${escapeHtml(description.trim())}</p>`
      : "";
    this.element.innerHTML = `
      <div class="tile__thumb">
        ${popularityBadge(popularity)}
        ${interestBadge(this.item)}
        ${this.playControl()}
        <div class="tile__ni">
          <button type="button" class="tile__ni-main">${escapeHtml(s.notInterested)}</button>
          <button type="button" class="tile__ni-caret" aria-label="${escapeHtml(s.moreOptions)}" title="${escapeHtml(s.moreOptions)}">&#9662;</button>
        </div>
      </div>
      <h3 class="tile__title">${headline}</h3>
      ${desc}
      <div class="tile__meta">
        <span class="tile__outlet">${escapeHtml(outletDomain)}</span>
        ${topicChips}
      </div>
      ${postLink}`;
    this.setThumbnail(imageUrl);

    this.element.querySelector<HTMLElement>(".tile__link")?.addEventListener("click", (e) => {
      if (e.ctrlKey || e.metaKey || e.shiftKey) e.stopPropagation(); // the browser's own "open in a new tab"
      else e.preventDefault(); // the tile's click handler opens it
    });

    // Opening the post must not also trigger the tile's article-open handler.
    // `preventDefault` because following the anchor itself would bypass the
    // opener seam — which on Android means navigating the app away.
    this.element.querySelector(".tile__post")?.addEventListener("click", (e) => {
      e.stopPropagation();
      e.preventDefault();
      if (postHref) this.actions.onOpenExternal(postHref);
    });

    // The play button plays here; the rest of the tile keeps its own click.
    this.element.querySelector(".tile__play")?.addEventListener("click", (e) => {
      e.stopPropagation();
      this.actions.onPlay(this.item);
    });

    this.wireNotInterested();
    this.wireInterestReset();
  }

  /**
   * The thumbnail's video affordance. A playable video tile gets a large,
   * centred ▶ button and a badge with its length and host; an article that
   * embeds a playable video gets a smaller "▶ Video" button (the tile itself
   * still opens the article). A video that can't play here keeps the quiet ▶
   * marker — the tile opens it on the site. Nothing is loaded from the video
   * host until the button is pressed: the picture is the already-known poster.
   */
  private playControl(): string {
    const { kind, title, video } = this.item;
    const s = getStrings().tile;
    if (!video || !this.actions.canPlay(this.item)) {
      return kind === "video" ? '<span class="tile__play-mark" aria-hidden="true">&#9654;</span>' : "";
    }
    const label = escapeHtml(s.playVideo);
    const tip = escapeHtml(format(s.playVideoTitle, { title }));
    const length = video.durationSec > 0 ? formatDuration(video.durationSec) : "";
    if (kind !== "video") {
      const extra = length ? ` <span class="tile__play-len">${escapeHtml(length)}</span>` : "";
      return `<button type="button" class="tile__play tile__play--pill" aria-label="${label}" title="${tip}"><span aria-hidden="true">&#9654;</span> ${escapeHtml(s.playVideoShort)}${extra}</button>`;
    }
    const host = escapeHtml(video.provider || this.item.outletDomain);
    // Length and host as separate pieces: a phone's small thumbnail shows the length only.
    const badge = length
      ? `<span class="tile__vbadge"><span class="tile__vlen">${escapeHtml(length)}</span><span class="tile__vhost"> · ${host}</span></span>`
      : `<span class="tile__vbadge tile__vbadge--host">${host}</span>`;
    return `<button type="button" class="tile__play tile__play--big" aria-label="${label}" title="${tip}"><span class="tile__play-icon" aria-hidden="true">&#9654;</span></button>
        ${badge}`;
  }

  /**
   * Set the thumbnail through the CSSOM rather than an inline `style="..."`
   * string, so a crafted image URL can't break out of `url()` and inject other
   * declarations. Only http(s) URLs are accepted; the serialized `URL.href` is
   * placed in a double-quoted CSS string with `"` and `\` escaped.
   */
  private setThumbnail(imageUrl: string | null): void {
    const thumb = this.element.querySelector<HTMLElement>(".tile__thumb");
    const href = imageUrl ? httpUrl(imageUrl) : null;
    if (!thumb || !href) return;
    thumb.style.backgroundImage = `url("${href.replace(/["\\]/g, "\\$&")}")`;
  }

  /** The interest badge's reset control (present only when suppressed). */
  private wireInterestReset(): void {
    this.element.querySelector(".tile__interest-reset")?.addEventListener("click", (e) => {
      e.stopPropagation();
      const topic = this.item.gatingTopic;
      if (topic) this.actions.onResetTopic(this.item, topic);
    });
  }

  /** Wire the hover-only "Not interested" split-button and its dropdown caret. */
  private wireNotInterested(): void {
    // Any click within the control must not open the article.
    this.element.querySelector(".tile__ni")?.addEventListener("click", (e) => e.stopPropagation());
    this.element.querySelector(".tile__ni-main")?.addEventListener("click", (e) => {
      e.stopPropagation();
      this.closeMenu();
      this.actions.onNotInterested(this.item);
    });
    this.element.querySelector(".tile__ni-caret")?.addEventListener("click", (e) => {
      e.stopPropagation();
      if (this.menu) this.closeMenu();
      else this.openMenu();
    });
  }

  private openMenu(): void {
    const s = getStrings().tile;
    const menu = document.createElement("div");
    menu.className = "tile__ni-menu";

    if (this.item.topics.length > 0) {
      const title = document.createElement("p");
      title.className = "tile__ni-menu-title";
      title.textContent = s.notInterestedMenuTitle;
      menu.appendChild(title);
      for (const topic of this.item.topics) {
        menu.appendChild(
          this.menuItem(topicLabel(topic), () => this.actions.onNotInterestedTopic(this.item, topic)),
        );
      }
      const sep = document.createElement("div");
      sep.className = "tile__ni-menu-sep";
      menu.appendChild(sep);
    }

    const block = this.menuItem(format(s.blockOutlet, { domain: this.item.outletDomain }), () =>
      this.actions.onBlockOutlet(this.item),
    );
    block.classList.add("tile__ni-menu-block");
    menu.appendChild(block);

    document.body.appendChild(menu);
    this.menu = menu;
    this.element.classList.add("tile--menu-open");
    this.positionMenu();

    document.addEventListener("pointerdown", this.onDocPointer, true);
    document.addEventListener("keydown", this.onKey);
    window.addEventListener("scroll", this.onReflow, true);
    window.addEventListener("resize", this.onReflow);
  }

  private menuItem(label: string, onPick: () => void): HTMLButtonElement {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "tile__ni-menu-item";
    btn.textContent = label;
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.closeMenu();
      onPick();
    });
    return btn;
  }

  /**
   * Anchor the floating menu to the caret, clamped into the *safe* viewport.
   *
   * Under edge-to-edge (Android 15+) `innerWidth`/`innerHeight` include the
   * strips behind the system bars, so clamping to them alone can park the menu
   * under the status or navigation bar, where taps never reach it.
   */
  private positionMenu(): void {
    if (!this.menu) return;
    const caret = this.element.querySelector<HTMLElement>(".tile__ni-caret");
    if (!caret) return;
    const rect = caret.getBoundingClientRect();
    const { offsetWidth: w, offsetHeight: h } = this.menu;
    const { menuViewportMarginPx: margin, menuOffsetPx: gap } = getConfig().ui.tile;
    const safe = safeAreaInsets();
    const minX = margin + safe.left;
    const maxX = window.innerWidth - safe.right - w - margin;
    const minY = margin + safe.top;
    const maxY = window.innerHeight - safe.bottom - margin;
    const left = Math.max(minX, Math.min(rect.right - w, maxX));
    let top = rect.bottom + gap;
    if (top + h > maxY) top = Math.max(minY, rect.top - h - gap);
    this.menu.style.left = `${left}px`;
    this.menu.style.top = `${top}px`;
  }

  private closeMenu(): void {
    if (!this.menu) return;
    this.menu.remove();
    this.menu = null;
    this.element.classList.remove("tile--menu-open");
    document.removeEventListener("pointerdown", this.onDocPointer, true);
    document.removeEventListener("keydown", this.onKey);
    window.removeEventListener("scroll", this.onReflow, true);
    window.removeEventListener("resize", this.onReflow);
  }
}

/**
 * The safe-area insets in CSS pixels, for positioning a `fixed` element that CSS
 * can't place on its own. Reads the same `--sa-*` tokens `base.css` defines, so
 * the Capacitor-injected values and the `env()` browser fallback are resolved in
 * exactly one place. All zero off an edge-to-edge device.
 */
function safeAreaInsets(): { top: number; right: number; bottom: number; left: number } {
  const styles = getComputedStyle(document.documentElement);
  const px = (name: string): number => parseFloat(styles.getPropertyValue(name)) || 0;
  return {
    top: px("--sa-top"),
    right: px("--sa-right"),
    bottom: px("--sa-bottom"),
    left: px("--sa-left"),
  };
}

/**
 * A corner badge showing the item's normalized popularity `p ∈ [0,1]` — the
 * sigmoid of its engagement z-score against the outlet's own baseline. Hot/warm
 * items get a flame and a tint; cold ones a muted dot, so the eye can read
 * relative popularity at a glance (docs/SCORING.md §7).
 */
function popularityBadge(popularity: number): string {
  const { hotThreshold, warmThreshold } = getConfig().ui.tile;
  const pct = formatPercent(Math.min(1, Math.max(0, popularity)));
  const level =
    popularity >= hotThreshold ? "hot" : popularity >= warmThreshold ? "warm" : "cold";
  const glyph = level === "cold" ? "&#9679;" : "&#128293;"; // ● or 🔥
  const title = escapeHtml(format(getStrings().tile.popularityTitle, { value: pct }));
  return `<span class="tile__pop tile__pop--${level}" title="${title}">${glyph} ${escapeHtml(pct)}</span>`;
}

/**
 * The second badge (docs/SCORING.md §7): the item's stored `interestSignal`. A
 * positive signal (loved) tints up; a negative one (being suppressed) tints
 * down, names the topic driving it, and offers a one-click reset to neutral —
 * the visible, reversible safety valve for a wrong learned inference. Near
 * neutral there's no badge, keeping the wall quiet.
 */
function interestBadge(item: NewsItem): string {
  const signal = item.interestSignal;
  const s = getStrings().tile;
  const threshold = getConfig().ui.tile.interestBadgeThreshold;
  if (signal >= threshold) {
    const title = escapeHtml(s.interestLovedTitle);
    return `<span class="tile__interest tile__interest--up" title="${title}">&#9829;</span>`;
  }
  if (signal <= -threshold) {
    const topic = item.gatingTopic ? topicLabel(item.gatingTopic) : "";
    const title = escapeHtml(format(s.interestSuppressedTitle, { topic }));
    const reset = item.gatingTopic
      ? `<button type="button" class="tile__interest-reset" title="${escapeHtml(
          format(s.interestResetTitle, { topic }),
        )}">${escapeHtml(s.interestReset)}</button>`
      : "";
    return `<span class="tile__interest tile__interest--down" title="${title}">&#8595; ${escapeHtml(topic)}${reset}</span>`;
  }
  return "";
}
