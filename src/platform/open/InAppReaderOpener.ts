import type { ArticleHint, Opener } from "./Opener.js";
import { httpUrl } from "../../util/url.js";
import { createLogger } from "../../util/log.js";

const log = createLogger("opener");

export interface InAppReaderDeps {
  /** The way out of the app, for everything the reading view isn't for. */
  outside: Opener;
  /** The person's setting, asked on every tap. */
  enabled: () => Promise<boolean>;
}

/**
 * Articles open in the app's own reading view (`ui/ReadingView`): Android, whose browser tab
 * has no reader view an app could ask for. Which view that is the page says (`attach`), as this
 * layer knows of none; until then, and for whoever has switched it off, articles open outside
 * like everything else. So does a story known to be for subscribers only: there is nothing to
 * read in the app, and in the browser the user may be signed in.
 *
 * Nothing in here is about Android: another target gets the view by choosing this opener in
 * `app/Bootstrap.ts` (and shipping `public/vendor/readability`, docs/ARCHITECTURE.md).
 */
export class InAppReaderOpener implements Opener {
  private show: ((url: string) => void) | null = null;

  constructor(private readonly deps: InAppReaderDeps) {}

  /** The reading view is there: articles go to `show` from now on. */
  attach(show: (url: string) => void): void {
    this.show = show;
  }

  open(url: string): void {
    this.deps.outside.open(url);
  }

  openArticle(url: string, about: ArticleHint = {}): void {
    const href = httpUrl(url);
    if (href) void this.route(href, about);
  }

  private async route(href: string, about: ArticleHint): Promise<void> {
    if (about.paywalled || !this.show) return this.open(href);
    let wanted = true;
    try {
      wanted = await this.deps.enabled();
    } catch (err) {
      log.warn("couldn't read the setting for the reading view", err);
    }
    if (wanted) this.show(href);
    else this.open(href);
  }
}
