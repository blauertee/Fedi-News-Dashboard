import type { DiscoveredOutlet, SourceDiscovery } from "../discovery/SourceDiscovery.js";
import type { FollowService } from "../discovery/FollowService.js";

/**
 * The Discover UI: language picker, a list that streams outlets in as they
 * resolve (re-sorting to followers-desc), and tick-to-follow. Confirming a
 * ticked outlet calls FollowService (follow first, then add to list).
 */
export class DiscoverPanel {
  readonly element: HTMLElement;

  constructor(
    private readonly discovery: SourceDiscovery,
    private readonly follow: FollowService,
  ) {
    this.element = document.createElement("section");
    this.element.className = "discover";
  }

  async open(languageQids: string[]): Promise<void> {
    this.element.classList.add("discover--open");
    for await (const outlet of this.discovery.discover(languageQids)) {
      this.renderRow(outlet);
    }
  }

  private renderRow(_outlet: DiscoveredOutlet): void {
    void this.follow;
    // TODO (Phase 1F): render a tickable row; on confirm -> this.follow.add(...).
  }
}
