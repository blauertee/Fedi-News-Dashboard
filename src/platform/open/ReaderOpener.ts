import type { NetFacade } from "../net/NetFacade.js";
import { WebOpener } from "./Opener.js";
import { readerVerdict } from "./readable.js";
import { webext, type WebExt } from "../ext/webext.js";
import { httpUrl } from "../../util/url.js";
import { getConfig } from "../../config/Config.js";
import { createLogger } from "../../util/log.js";

const log = createLogger("opener");

export interface ReaderOpenerDeps {
  tabs: WebExt["tabs"];
  net: NetFacade;
  /** The person's setting, asked on every click. */
  enabled: () => Promise<boolean>;
}

/**
 * Firefox on a computer: articles open in the browser's own **reader view** —
 * large, clean text without banners — in a tab that belongs to this page, so
 * closing it comes back here. `tabs.create` needs no permission for this.
 *
 * The reader has a dead end: for a page it can't make sense of it shows "Failed
 * to load article" and stays there, and an extension can't see into a reader
 * tab to notice. So while the reader opens, the page is read once more from
 * here (at most `extension.readerView.checkMaxBytes`, no cookies) and judged by
 * `readerVerdict`; if the reader has nothing to show, or only the free lines of
 * a subscribers-only story, the tab moves on to the normal page. Everything
 * else (videos, posts, links) opens normally.
 */
export class ReaderOpener extends WebOpener {
  constructor(private readonly deps: ReaderOpenerDeps) {
    super();
  }

  override openArticle(url: string): void {
    const href = httpUrl(url);
    if (href) void this.openInReader(href);
  }

  private async openInReader(href: string): Promise<void> {
    const { tabs } = this.deps;
    let opener: { openerTabId?: number } = {};
    let reader = false;
    let id: number | undefined;
    const loads = watchLoads(tabs); // before the tab exists, so its first load isn't missed
    try {
      const own = (await tabs.getCurrent?.())?.id;
      if (own !== undefined) opener = { openerTabId: own };
      reader = await this.deps.enabled();
      id = (await tabs.create({ url: href, ...opener, ...(reader ? { openInReaderMode: true } : {}) }))?.id;
    } catch (err) {
      log.warn("couldn't open a reader tab; opening the page normally", err);
      loads.stop();
      super.open(href);
      return;
    }
    if (reader && id !== undefined && !(await this.readerWorks(href))) {
      // Sent on while it is still opening, a reader tab ignores the new address
      // now and then (3 of 20 times in Firefox 162) and stays in the dead end.
      await loads.finished(id, getConfig().extension.readerView.checkTimeoutMs);
      await this.showPage(id, href);
    }
    loads.stop();
  }

  /** False only when we know better than the reader; no answer to our own request proves nothing. */
  private async readerWorks(href: string): Promise<boolean> {
    const { checkTimeoutMs, checkMaxBytes, ...limits } = getConfig().extension.readerView;
    try {
      const res = await this.deps.net.scrape({ url: href, timeoutMs: checkTimeoutMs, maxBytes: checkMaxBytes });
      const verdict = res.ok ? readerVerdict(await res.text(), limits) : `HTTP ${res.status}`;
      if (verdict !== "article") log.info("no reader view for this page", { verdict });
      return verdict === "article";
    } catch (err) {
      log.info("couldn't check the page for the reader", String(err));
      return true;
    }
  }

  /** Move the reader tab on to the page itself — unless the person already left it. */
  private async showPage(id: number, href: string): Promise<void> {
    const { tabs } = this.deps;
    try {
      // A reader tab's address is hidden from us; one we can read is a website.
      if ((await tabs.get?.(id))?.url) return;
      await tabs.update?.(id, { url: href, loadReplace: true });
    } catch {
      // Closed meanwhile.
    }
  }
}

/** Which tabs have finished loading something since this was called. */
function watchLoads(tabs: WebExt["tabs"]): { finished(id: number, maxMs: number): Promise<void>; stop(): void } {
  const done = new Set<number>();
  const waiting = new Map<number, () => void>();
  const onUpdated = (id: number, change: { status?: string }): void => {
    if (change.status !== "complete") return;
    done.add(id);
    waiting.get(id)?.();
  };
  tabs.onUpdated?.addListener(onUpdated);
  return {
    finished: (id, maxMs) =>
      new Promise((resolve) => {
        if (done.has(id) || !tabs.onUpdated) return resolve();
        const timer = setTimeout(resolve, maxMs);
        waiting.set(id, () => {
          clearTimeout(timer);
          resolve();
        });
      }),
    stop: () => tabs.onUpdated?.removeListener(onUpdated),
  };
}

/**
 * Whether this browser can open a tab in reader view: Firefox (the only one
 * with `tabs.toggleReaderMode`) on a computer — Firefox for Android has another
 * tab model and its own reader button.
 */
export function supportsReaderTabs(userAgent = navigator.userAgent): boolean {
  return typeof webext().tabs.toggleReaderMode === "function" && !/android/i.test(userAgent);
}
