import type { NewsItem } from "../domain/models.js";
import { escapeHtml } from "../util/url.js";

/**
 * One tile in the wall. Owns its DOM node and upgrades in place (never a node
 * replacement), so enrichment/score landing later doesn't disturb the layout.
 */
export class Tile {
  readonly element: HTMLElement;

  constructor(private item: NewsItem) {
    this.element = document.createElement("article");
    this.element.className = "tile";
    this.render();
  }

  update(item: NewsItem): void {
    this.item = item;
    this.render();
  }

  private render(): void {
    const { title, outletDomain, topics, imageUrl, kind, postUrl, popularity } = this.item;
    const thumbStyle = imageUrl ? `background-image:url('${encodeURI(imageUrl)}')` : "";
    const untagged = topics.length === 0;
    this.element.classList.toggle("tile--untagged", untagged);
    const topicChips = untagged
      ? '<span class="tile__untagged" title="No topics yet">untagged</span>'
      : topics.map((t) => `<span class="tile__topic">${escapeHtml(t)}</span>`).join("");
    const postLink = postUrl
      ? `<a class="tile__post" href="${encodeURI(postUrl)}" target="_blank" rel="noopener">View Fediverse post &#8599;</a>`
      : "";
    this.element.innerHTML = `
      <div class="tile__thumb" style="${thumbStyle}">
        ${popularityBadge(popularity)}
        ${kind === "video" ? '<span class="tile__play">&#9654;</span>' : ""}
      </div>
      <h3 class="tile__title">${escapeHtml(title)}</h3>
      <div class="tile__meta">
        <span class="tile__outlet">${escapeHtml(outletDomain)}</span>
        ${topicChips}
      </div>
      ${postLink}`;

    // Opening the post must not also trigger the tile's article-open handler.
    this.element
      .querySelector(".tile__post")
      ?.addEventListener("click", (e) => e.stopPropagation());
  }
}

/**
 * A corner badge showing the item's popularity — its engagement z-score against
 * the outlet's own baseline. Above-baseline items get a flame and a warm/hot
 * tint; at-or-below baseline shows a muted dot, so the eye can read relative
 * popularity at a glance (README "Ranking").
 */
function popularityBadge(popularity: number): string {
  const rounded = Math.round(popularity * 10) / 10;
  const level = popularity >= 1.5 ? "hot" : popularity >= 0.5 ? "warm" : "cold";
  const sign = rounded > 0 ? "+" : "";
  const glyph = level === "cold" ? "&#9679;" : "&#128293;"; // ● or 🔥
  const title = `Popularity ${sign}${rounded}σ vs this outlet's baseline`;
  return `<span class="tile__pop tile__pop--${level}" title="${title}">${glyph} ${sign}${rounded}</span>`;
}
