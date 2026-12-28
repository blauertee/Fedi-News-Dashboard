import type { Platform } from "./Bootstrap.js";
import { WALL_CHANNEL, type WallMessage } from "./RefreshProtocol.js";
import type { TabChannel } from "../platform/sync/TabChannel.js";
import { getConfig } from "../config/Config.js";
import { frequentSites, type FrequentSite } from "../startpage/frequentSites.js";
import { createStartPageServices } from "../startpage/services.js";
import { StartPagePrefs } from "../startpage/StartPagePrefs.js";
import { typedAddress } from "../startpage/typedAddress.js";
import type { WeatherGlance } from "../startpage/weather/weather.js";
import { NewTabHead } from "../ui/NewTabHead.js";
import { StartBlock } from "../ui/StartBlock.js";
import { attempt } from "../util/attempt.js";

/** What the user wants to see, and may. */
interface Wanted {
  search: boolean;
  /** Null: not decided. */
  sites: boolean | null;
  granted: boolean;
}

/**
 * The start block of a new tab (`ui/StartBlock`): what it shows, and what becomes of a click.
 *
 * It belongs to the page's shell (`public/ext/newtab.html`), not to the news: it works before
 * anybody has signed in, and `main.ts` puts it on the page before it starts the app. All it
 * asks is the browser itself, and the store for the weather fetched last — nothing here makes a
 * request, and the sites are read each time a tab opens and stored nowhere. Reading begins with
 * the constructor, beside the texts and settings the page has to wait for anyway.
 */
export class NewTabStart {
  private readonly prefs: StartPagePrefs;
  private readonly channel: TabChannel<WallMessage>;
  private readonly engine: Promise<string | null>;
  /** From the store, so that it is there with the first paint; from then on it is the front page's to keep up. */
  private readonly weather: Promise<WeatherGlance | null>;
  /** Null until the block is shown. */
  head: NewTabHead | null = null;
  private wanted: Promise<Wanted>;
  /** The list being read, or read, since it is known to be wanted. */
  private sites: Promise<FrequentSite[]> | null = null;
  private block!: StartBlock;
  /** The browser is asking the user: its answer decides, not what is stored until then. */
  private asking = false;

  constructor(
    private readonly root: HTMLElement,
    private readonly platform: Pick<Platform, "net" | "locationConsent" | "storage" | "webSearch" | "topSites" | "channel">,
  ) {
    this.prefs = new StartPagePrefs(platform.storage);
    this.channel = platform.channel<WallMessage>(WALL_CHANNEL);
    this.engine = platform.webSearch?.engineName().catch(() => null) ?? Promise.resolve(null);
    this.weather = createStartPageServices(platform).weather.glance().catch(() => null);
    this.wanted = this.read();
    void this.wanted.then((now) => {
      if (showsSites(now)) this.sites = this.readSites();
    });
  }

  /** Put it on the page, once the texts are there. */
  async show(): Promise<void> {
    const [wanted, weather] = await Promise.all([this.wanted, this.weather]);
    const head = (this.head = new NewTabHead());
    head.setWeather(weather);
    this.block = new StartBlock(head, {
      onSubmit: (text) => this.submit(text),
      onShowSites: () => void this.askForSites(),
      onTurnDownSites: () => void this.turnDownSites(),
    });
    this.root.prepend(this.block.element);
    void this.engine.then((name) => this.block.setEngine(name));
    this.draw(wanted);
    // The switches in the settings, here or in another tab; the permission, wherever it is given or withdrawn.
    this.channel.subscribe((msg) => {
      if (msg.type === "startPage") void this.update();
    });
    this.platform.topSites?.onChange(() => void this.update());
    // Left open overnight, before the sign-in, too.
    document.addEventListener("visibilitychange", () => document.hidden || head.keepDate());
  }

  private async submit(text: string): Promise<void> {
    const webSearch = this.platform.webSearch!;
    const address = typedAddress(text, (host) => webSearch.hasKnownEnding(host));
    if (address) location.assign(address);
    else await webSearch.search(text);
  }

  private async read(): Promise<Wanted> {
    const { webSearch, topSites } = this.platform;
    const [search, sites, granted] = await Promise.all([
      attempt("read a setting", this.prefs.newTabSearch()),
      attempt("read a setting", this.prefs.newTabSites()),
      topSites ? attempt("look for a permission", topSites.granted()) : false,
    ]);
    // Where the settings can't be read nobody knows what was decided: the field, and no offer.
    return { search: webSearch !== null && search !== false, sites: topSites === null || sites === undefined ? false : sites, granted: granted === true };
  }

  private async update(): Promise<void> {
    if (this.asking) return;
    const before = await this.wanted;
    this.wanted = this.read();
    const now = await this.wanted;
    if (!this.asking && JSON.stringify(now) !== JSON.stringify(before)) this.draw(now);
  }

  private draw(wanted: Wanted): void {
    this.block.setSearch(wanted.search);
    if (!showsSites(wanted)) {
      this.sites = null;
      return this.block.setSites({ kind: wanted.sites === false ? "none" : "offer" });
    }
    this.block.setSites({ kind: "waiting" });
    void this.showSites(false);
  }

  /** `asked`: just now, so that there are none needs a word. */
  private async showSites(asked: boolean): Promise<void> {
    const reading = (this.sites ??= this.readSites());
    const sites = await reading;
    if (this.sites !== reading) return; // no longer wanted
    this.block.setSites(sites.length > 0 ? { kind: "sites", sites } : { kind: asked ? "noneYet" : "none" });
  }

  /** The browser's list. While it is starting it may have none yet (`AboutNewTab.getTopSites` in Firefox): then once more, for a little while. */
  private async readSites(): Promise<FrequentSite[]> {
    const { maxSites, sitesRetries, sitesRetryMs } = getConfig().startPage.newTab;
    for (let left = sitesRetries; ; left--) {
      const lists = await attempt("read the most visited sites", this.platform.topSites!.lists());
      // Its own list empty, though the user does visit some: not ready yet.
      const isReady = !lists || lists.shown.length > 0 || lists.own.length === 0;
      if (isReady || left === 0) return lists ? frequentSites(lists, maxSites) : [];
      await new Promise((r) => setTimeout(r, sitesRetryMs));
    }
  }

  private async askForSites(): Promise<void> {
    // Straight into the request — no await before it (user-gesture rule).
    const request = this.platform.topSites!.request();
    this.asking = true;
    const allowed = await attempt("ask for the most visited sites", request);
    if (allowed) await this.decide(true);
    this.wanted = this.read();
    const now = await this.wanted;
    this.asking = false;
    if (!allowed) this.block.setSites({ kind: "offer", denied: true });
    else if (showsSites(now)) await this.showSites(true);
    else this.draw(now);
  }

  private async turnDownSites(): Promise<void> {
    this.block.setSites({ kind: "turnedDown" });
    await this.decide(false);
    this.wanted = this.read();
  }

  /** Stored, and other new tabs told. */
  private async decide(on: boolean): Promise<void> {
    await attempt("note whether the sites are wanted", this.prefs.setNewTabSites(on));
    this.channel.post({ type: "startPage" });
  }
}

function showsSites({ sites, granted }: Wanted): boolean {
  return sites === true && granted;
}
