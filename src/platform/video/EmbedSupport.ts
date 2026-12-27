import type { EmbedRule } from "../../config/Config.js";
import { getConfig } from "../../config/Config.js";
import { webext } from "../ext/webext.js";
import { createLogger } from "../../util/log.js";

const log = createLogger("embed");

/**
 * What a target can do for the page's video player beyond a plain `<video>`
 * (which plays everywhere): whether a provider's player iframe can work here,
 * and what has to happen before one loads. A capability like `HostAccess`,
 * chosen once in `Bootstrap`.
 *
 * The one real difference between targets is the **Referer**. YouTube's
 * embedded player refuses to play ("Error 153") when its request carries no
 * Referer. A page with a web origin (the dev page, Android's
 * `https://localhost`) sends its origin; an extension page (`moz-extension://`,
 * `chrome-extension://`) and a `file://` page send none.
 */
export interface EmbedSupport {
  /**
   * This page is an app of its own, without tabs around it: a player may open no window and
   * can't fill the screen by itself (the page's player does). It gets the frame made for that
   * (`ui.videoPlayer.appIframeAllow`, `.appIframeSandbox`).
   */
  readonly isApp?: boolean;
  /** Whether a player from `rule` can play on this target at all (else: open the site). */
  canEmbed(rule: EmbedRule): boolean;
  /**
   * Get ready to load a player from `rule`. Resolves false when that failed —
   * the player then offers the site instead of showing a dead frame.
   */
  prepare(rule: EmbedRule): Promise<boolean>;
  /** Undo `prepare` once the player is gone (closed, logout, pool rebuilt). */
  release(): Promise<void>;
}

/**
 * The dev page and the standalone build: an http(s) page has an origin to send
 * as Referer (`referrerpolicy` on the iframe decides how much of it). A
 * `file://` page has none, so players that need one aren't offered there.
 */
export class PageEmbedSupport implements EmbedSupport {
  constructor(private readonly hasOrigin: boolean) {}

  canEmbed(rule: EmbedRule): boolean {
    return this.hasOrigin || !rule.refererFilter;
  }

  async prepare(rule: EmbedRule): Promise<boolean> {
    return this.canEmbed(rule);
  }

  async release(): Promise<void> {}
}

/**
 * The browser extension. A player that needs a Referer gets one from a
 * declarativeNetRequest **session** rule that sets `extension.embedReferer` on
 * sub-frame requests matching the rule's `refererFilter` — scoped to this tab
 * (`tabIds`) and to frames this extension's own page embeds
 * (`initiatorDomains`: the extension's origin), installed only when such a
 * video is about to play (never at startup), and removed again when the player
 * closes. When the tab leaves the page with the player open, Firefox no longer
 * delivers the removal; the leftover rule then matches nothing a website in
 * that tab does, and is replaced by the next play or gone with the session. One
 * rule per tab (its id derives from the tab id), so several dashboard tabs
 * never clobber each other's.
 *
 * Uses the `declarativeNetRequestWithHostAccess` permission: no install-time
 * warning in Firefox or Chrome, and it only acts where the extension already
 * has host access (the manifest's `<all_urls>`). If the user withdrew that
 * access, the rule would have no effect: `prepare` then answers false, and the
 * player offers the site instead of YouTube's error page.
 *
 * A player whose CSP admits only web parents (`EmbedRule.webParentsOnly`) is
 * not offered in a `chrome-extension://` page, where Chromium would show its
 * "refused to connect" error inside the frame.
 */
export class ExtensionEmbedSupport implements EmbedSupport {
  private ruleId: number | null = null;
  /** Rule updates run one after another (a "Next video" releases, then prepares). */
  private chain: Promise<unknown> = Promise.resolve();

  canEmbed(rule: EmbedRule): boolean {
    // A player that admits only web parents refuses a chrome-extension:// page.
    if (rule.webParentsOnly && location.protocol === "chrome-extension:") return false;
    return !rule.refererFilter || Boolean(webext().declarativeNetRequest);
  }

  prepare(rule: EmbedRule): Promise<boolean> {
    return this.serialize(() => this.install(rule));
  }

  release(): Promise<void> {
    return this.serialize(() => this.uninstall());
  }

  private serialize<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => undefined);
    return run;
  }

  private async install(rule: EmbedRule): Promise<boolean> {
    if (!rule.refererFilter) return true;
    const dnr = webext().declarativeNetRequest;
    const tabs = webext().tabs;
    if (!dnr || !tabs.getCurrent) return false;
    try {
      const player = new URL(rule.embed.replace(/\{\w+\}/g, "x"));
      const access = await webext().permissions?.contains({ origins: [`${player.origin}/*`] });
      if (access === false) return false;
      const tab = await tabs.getCurrent();
      // Without a tab id the rule couldn't be scoped to this page: don't add one.
      if (tab?.id === undefined || tab.id < 0) return false;
      const id = tab.id + 1; // rule ids must be ≥ 1; tab ids start at 0 in Firefox
      await dnr.updateSessionRules({
        removeRuleIds: [id],
        addRules: [
          {
            id,
            priority: 1,
            action: {
              type: "modifyHeaders",
              requestHeaders: [{ header: "referer", operation: "set", value: getConfig().extension.embedReferer }],
            },
            condition: {
              urlFilter: rule.refererFilter,
              resourceTypes: ["sub_frame"],
              tabIds: [tab.id],
              initiatorDomains: [location.hostname],
            },
          },
        ],
      });
      this.ruleId = id;
      log.debug("embed referer rule installed", { id, filter: rule.refererFilter });
      return true;
    } catch (err) {
      log.warn("could not install the embed referer rule", err);
      return false;
    }
  }

  private async uninstall(): Promise<void> {
    const id = this.ruleId;
    if (id === null) return;
    this.ruleId = null;
    try {
      await webext().declarativeNetRequest?.updateSessionRules({ removeRuleIds: [id] });
      log.debug("embed referer rule removed", { id });
    } catch (err) {
      log.warn("could not remove the embed referer rule", err);
    }
  }
}

/**
 * Android (Capacitor WebView): players work as on the dev page. The app's page has a web
 * origin, `https://localhost`, which goes out as the Referer YouTube asks for — no rule and
 * nothing native is needed for that.
 *
 * What they must not do is lead away: in a WebView a link or pop-up of the player ("Watch on
 * YouTube", share, logos) would replace the running app. So their frame is sandboxed without
 * pop-ups and without a way to the top window (`isApp`); such a link does nothing, and the way
 * to the site is the page's own button, through the `Opener`. (Should a navigation get past
 * that, Capacitor hands every address but the app's own to the browser.)
 *
 * One condition: on a WebView too old for origin-bound message channels Capacitor's bridge is an
 * object every frame can reach, a stranger's player too — and with it the sign-in. There only
 * plain video files play in the app, as they need no frame.
 */
export class NativeEmbedSupport implements EmbedSupport {
  readonly isApp = true;

  canEmbed(): boolean {
    // The safe channel is an event target; the old object has nothing but `postMessage`.
    const bridge = (globalThis as { androidBridge?: { addEventListener?: unknown } }).androidBridge;
    return typeof bridge?.addEventListener === "function";
  }

  async prepare(): Promise<boolean> {
    return this.canEmbed();
  }

  async release(): Promise<void> {}
}
